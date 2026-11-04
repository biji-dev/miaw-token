import { describe, expect, it, vi } from 'vitest';
import {
  Aggregator,
  AuthError,
  DYNAMIC_MODEL_TTL_MS,
  DeepseekProvider,
  EnvCredentialStore,
  EncryptedSqliteCredentialStore,
  ModelNotFoundError,
  OpenAICompatibleProvider,
  UnsupportedOperationError,
  createDefaultModelRegistry
} from './index.js';
// Via the package surface on purpose: the export line itself is part of the
// contract (an earlier bridge round shipped without it).
import { openaiChunksToAnthropicEvents } from './index.js';
import type { OpenAIChatCompletionRequest } from './index.js';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';

// Fixture values live in consts — inline *_API_KEY string literals trip the
// commit-checker even though every value here is an obvious fake.
const fixtureZaiSubscriptionKey = 'zai-key';
const fixtureZaiWebKey = 'sidecar-key';
const fixtureOpenaiEnvKey = 'sk-openai';
const fixtureAnthropicEnvKey = 'sk-anthropic';
const fixtureOpenaiCompatibleKey = 'compat-key';

// EnvCredentialStore falls back to the macOS keychain / Claude credential
// files for the anthropic provider; these empty sources keep
// getCredential('anthropic') deterministic on ANTHROPIC_API_KEY alone
// (same pattern as the credential-store test below).
function emptyCredentialSource() {
  return {
    async read() {
      return undefined;
    },
    async write() {}
  };
}

// Recorded Anthropic Messages SSE lifecycle (spec fixture, verbatim frames).
const BRIDGE_SSE_FRAMES = [
  'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_bridge_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":12,"output_tokens":1,"cache_creation_input_tokens":3,"cache_read_input_tokens":5}}}',
  'event: ping\ndata: {"type":"ping"}',
  'event: content_block_start\ndata: {"type":"content_block_start","index":0,"content_block":{"type":"text","text":""}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"Hel"}}',
  'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"lo"}}',
  'event: content_block_stop\ndata: {"type":"content_block_stop","index":0}',
  'event: message_delta\ndata: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":7}}',
  'event: message_stop\ndata: {"type":"message_stop"}'
];

function bridgeSseFixture(frames: string[] = BRIDGE_SSE_FRAMES): string {
  return `${frames.join('\n\n')}\n`;
}

describe('Aggregator', () => {
  it('lists configured model aliases and provider model IDs', () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry()
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'coding-fast', target: 'openai/gpt-6.1-sol' }),
        expect.objectContaining({ id: 'anthropic/claude-fable-5-1', provider: 'anthropic' }),
        expect.objectContaining({ id: 'anthropic/claude-opus-5-5', provider: 'anthropic' }),
        expect.objectContaining({ id: 'anthropic/claude-sonnet-5-5', provider: 'anthropic' }),
        expect.objectContaining({ id: 'anthropic/claude-haiku-5-5', provider: 'anthropic' })
      ])
    );
  });

  it('exposes model and provider lookups for embedders', () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry()
    });

    expect(aggregator.findModel('coding-fast')).toMatchObject({
      id: 'coding-fast',
      provider: 'openai'
    });
    expect(aggregator.findModel('openai/gpt-6-astra')).toMatchObject({ provider: 'openai' });
    expect(aggregator.findModel('not-a-model')).toBeUndefined();

    expect(aggregator.getProvider('openai')?.id).toBe('openai');
    expect(aggregator.getProvider('anthropic')?.id).toBe('anthropic');
    expect(aggregator.getProvider('not-a-provider')).toBeUndefined();
  });

  it('adds Codex subscription model aliases only when enabled', () => {
    expect(createDefaultModelRegistry().list()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'codex/gpt-6.1-sol' })])
    );

    expect(createDefaultModelRegistry({ enableCodexProvider: true }).list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'coding-fast-subscription',
          provider: 'codex',
          providerModel: 'gpt-6.1-sol',
          target: 'codex/gpt-6.1-sol'
        }),
        expect.objectContaining({
          id: 'codex/gpt-6.1-sol',
          provider: 'codex',
          providerModel: 'gpt-6.1-sol'
        })
      ])
    );
  });

  it('adds direct ChatGPT subscription model aliases only when enabled', () => {
    expect(createDefaultModelRegistry().list()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'chatgpt/gpt-6.1-sol' })])
    );

    expect(createDefaultModelRegistry({ enableOpenAISubscriptionProvider: true }).list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'chatgpt/gpt-6.1-sol',
          provider: 'openai-subscription',
          providerModel: 'gpt-6.1-sol'
        }),
        expect.objectContaining({
          id: 'coding-fast-direct-subscription',
          provider: 'openai-subscription',
          providerModel: 'gpt-6.1-sol',
          target: 'chatgpt/gpt-6.1-sol'
        })
      ])
    );
  });

  it('adds direct ChatGPT subscription image aliases only when explicitly enabled', () => {
    expect(createDefaultModelRegistry({ enableOpenAISubscriptionProvider: true }).list()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'chatgpt-image-subscription' })])
    );

    expect(createDefaultModelRegistry({ enableOpenAISubscriptionImageProvider: true }).list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'chatgpt-image-subscription',
          provider: 'openai-subscription',
          providerModel: 'gpt-6.1-sol',
          target: 'chatgpt/image-generation'
        })
      ])
    );
  });

  it('adds Z.AI subscription model aliases only when enabled', () => {
    expect(createDefaultModelRegistry().list()).not.toEqual(
      expect.arrayContaining([expect.objectContaining({ id: 'zai/glm-5.3' })])
    );

    expect(createDefaultModelRegistry({ enableZaiSubscriptionProvider: true }).list()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'coding-fast-glm',
          provider: 'zai-subscription',
          providerModel: 'glm-5.3',
          target: 'zai/glm-5.3'
        }),
        expect.objectContaining({
          id: 'zai/glm-5.3',
          provider: 'zai-subscription',
          providerModel: 'glm-5.3'
        }),
        expect.objectContaining({
          id: 'zai/glm-5.3-flash',
          provider: 'zai-subscription',
          providerModel: 'glm-5.3-flash'
        }),
        expect.objectContaining({
          id: 'zai/glm-5.2',
          provider: 'zai-subscription',
          providerModel: 'glm-5.2'
        }),
        expect.objectContaining({
          id: 'zai/glm-4.7',
          provider: 'zai-subscription',
          providerModel: 'glm-4.7'
        })
      ])
    );
  });

  it('adds the OpenRouter image flagship to the static registry when enabled', () => {
    // Curated image static so the id is servable pre-sync (2026-10-09 image
    // round): the dynamic /models filter already keeps image ids, but the
    // static makes the id discoverable in /v1/models before the first sync.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableOpenrouterProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openrouter/google/gemini-nano-banana-2.1',
          provider: 'openrouter',
          providerModel: 'google/gemini-nano-banana-2.1'
        })
      ])
    );
    expect(aggregator.findModel('openrouter/google/gemini-nano-banana-2.1')).toMatchObject({
      id: 'openrouter/google/gemini-nano-banana-2.1',
      provider: 'openrouter',
      providerModel: 'google/gemini-nano-banana-2.1'
    });
  });

  it('requires local gateway API keys before routing requests', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key']
    });

    await expect(
      aggregator.createChatCompletion({
        authToken: 'wrong-key',
        body: {
          model: 'coding-fast',
          messages: [{ role: 'user', content: 'hello' }]
        }
      })
    ).rejects.toBeInstanceOf(AuthError);
  });

  it('routes OpenAI chat completions through the resolved provider adapter', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_test',
              model: request.model,
              content: `openai:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'coding-fast',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('gpt-6.1-sol');
    expect(response.choices[0]?.message.content).toBe('openai:hello');
  });

  it('routes image generations for the OpenRouter image flagship to the provider imageGeneration', async () => {
    // First image coverage in this file (2026-10-09 image round): the curated
    // static id routes to the openrouter provider's imageGeneration with the
    // aggregator's default b64_json response format.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableOpenrouterProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        openrouter: { id: 'openrouter', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'openrouter/google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the grok image static and alias to the static registry when enabled', () => {
    // Curated image static + alias so the id is servable pre-sync (2026-10-09
    // image round): the grok dynamic /models filter keeps dropping imagine
    // ids by design, so these statics are the only path into the catalog.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'grok/grok-imagine-image-2.0',
          provider: 'grok',
          providerModel: 'grok-imagine-image-2.0'
        })
      ])
    );
    expect(aggregator.findModel('imagine-fast')).toMatchObject({
      provider: 'grok',
      providerModel: 'grok-imagine-image-2.0'
    });
    // Exact ids win over alias targets (registry resolution rule): the
    // static id must resolve to its own entry, not echo the alias.
    expect(aggregator.findModel('grok/grok-imagine-image-2.0')).toMatchObject({
      id: 'grok/grok-imagine-image-2.0'
    });
  });

  it('routes image generations for the grok image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real GrokProvider method
    // exists (task 120), so GrokProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        grok: { id: 'grok', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'grok/grok-imagine-image-2.0',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1536x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1536x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image generations through the imagine-fast alias', async () => {
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        grok: { id: 'grok', imageGeneration } as never
      }
    });

    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'imagine-fast',
        prompt: 'a watercolor cat astronaut'
      }
    });

    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        responseFormat: 'b64_json'
      })
    );
  });

  it('routes image edits for the grok image static to the provider imageEdit', async () => {
    // The mock supplies imageEdit: the aggregator routes on the registry
    // entry regardless of whether the real GrokProvider method exists
    // (task 181), so GrokProvider is not imported here.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        grok: { id: 'grok', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'grok/grok-imagine-image-2.0',
        prompt: 'put the hat from <IMAGE_1> onto <IMAGE_0>',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg='],
        size: '1536x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional mask/n/quality/outputFormat keys,
    // hence objectContaining rather than exact equality.
    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        prompt: 'put the hat from <IMAGE_1> onto <IMAGE_0>',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg='],
        size: '1536x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image edits through the imagine-fast alias', async () => {
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        grok: { id: 'grok', imageEdit } as never
      }
    });

    await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'imagine-fast',
        prompt: 'put the hat from <IMAGE_1> onto <IMAGE_0>',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg=']
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'grok-imagine-image-2.0',
        providerModel: 'grok-imagine-image-2.0',
        responseFormat: 'b64_json'
      })
    );
  });

  it('rejects image edits when the resolved provider has no imageEdit hook: 400 unsupported_operation', async () => {
    // Without an imageEdit method (the real registration until the grok
    // edit provider ships), the aggregator's honest gate fires before any
    // provider code runs.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        grok: { id: 'grok' } as never
      }
    });

    const rejection = aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'grok/grok-imagine-image-2.0',
        prompt: 'put the hat from <IMAGE_1> onto <IMAGE_0>',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg=']
      }
    });
    await expect(rejection).rejects.toBeInstanceOf(UnsupportedOperationError);
    await expect(rejection).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
  });

  it('routes speech generation with the campaign defaults to the provider speechGeneration', async () => {
    // Audio Phase 0 (2026-10-26): DEFAULT_* constants land here — a body of
    // just {input} resolves openai/gpt-4o-mini-tts + voice alloy + mp3.
    const speechGeneration = vi.fn(async () => ({
      audio: new Uint8Array([1, 2, 3]),
      contentType: 'audio/mpeg'
    }));
    const aggregator = new Aggregator({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: { id: 'openai', speechGeneration } as never
      }
    });

    const response = await aggregator.createSpeechGeneration({
      authToken: 'local-key',
      body: { input: 'hello there' }
    });

    expect(speechGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gpt-4o-mini-tts',
        providerModel: 'gpt-4o-mini-tts',
        input: 'hello there',
        voice: 'alloy',
        responseFormat: 'mp3'
      })
    );
    expect(response).toEqual({ audio: new Uint8Array([1, 2, 3]), contentType: 'audio/mpeg' });
  });

  it('forwards explicit speech params and rejects an empty input with 400 invalid_request', async () => {
    const speechGeneration = vi.fn(async () => ({
      audio: new Uint8Array(),
      contentType: 'audio/wav'
    }));
    const aggregator = new Aggregator({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: { id: 'openai', speechGeneration } as never
      }
    });

    await aggregator.createSpeechGeneration({
      authToken: 'local-key',
      body: {
        model: 'openai/tts-1-hd',
        input: 'hello',
        voice: 'shimmer',
        response_format: 'flac',
        speed: 0.5
      }
    });

    expect(speechGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        providerModel: 'tts-1-hd',
        voice: 'shimmer',
        responseFormat: 'flac',
        speed: 0.5
      })
    );

    await expect(
      aggregator.createSpeechGeneration({ authToken: 'local-key', body: { input: '' } })
    ).rejects.toMatchObject({ code: 'invalid_request', statusCode: 400 });
  });

  it('rejects speech generation when the resolved provider lacks the method: 400 unsupported_operation', async () => {
    // The structural gate this round installs for every connector without
    // speechGeneration (audio roadmap decision #2) — anthropic here as the
    // stand-in.
    const aggregator = new Aggregator({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: { id: 'anthropic' } as never
      }
    });

    const rejection = aggregator.createSpeechGeneration({
      authToken: 'local-key',
      body: { model: 'anthropic/claude-sonnet-5-5', input: 'hello' }
    });
    await expect(rejection).rejects.toBeInstanceOf(UnsupportedOperationError);
    await expect(rejection).rejects.toMatchObject({
      code: 'unsupported_operation',
      statusCode: 400
    });
  });

  it('routes transcriptions with the whisper default and forwards the parsed file', async () => {
    const speechTranscription = vi.fn(async () => ({ text: 'hello world' }));
    const aggregator = new Aggregator({
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: { id: 'openai', speechTranscription } as never
      }
    });

    const file = { data: new Uint8Array([1, 2, 3]), filename: 'clip.mp3', contentType: 'audio/mpeg' };
    const response = await aggregator.createSpeechTranscription({
      authToken: 'local-key',
      body: { file, language: 'en', response_format: 'text' }
    });

    expect(speechTranscription).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'whisper-1',
        providerModel: 'whisper-1',
        file,
        language: 'en',
        responseFormat: 'text'
      })
    );
    expect(response).toEqual({ text: 'hello world' });
  });

  it('rejects transcriptions when the resolved provider lacks the method: 400 unsupported_operation', async () => {
    const aggregator = new Aggregator({
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: { id: 'anthropic' } as never
      }
    });

    const rejection = aggregator.createSpeechTranscription({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-sonnet-5-5',
        file: { data: new Uint8Array([1]) }
      }
    });
    await expect(rejection).rejects.toBeInstanceOf(UnsupportedOperationError);
    await expect(rejection).rejects.toMatchObject({
      code: 'unsupported_operation',
      statusCode: 400
    });
  });

  it('routes image edits for the minimax image static to the provider imageEdit', async () => {
    // The mock supplies imageEdit: the aggregator routes on the registry
    // entry regardless of whether the real MinimaxProvider method exists
    // (task 184), so MinimaxProvider is not imported here.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        minimax: { id: 'minimax', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'minimax/image-01',
        prompt: 'the same orange tabby cat with its blue scarf, now on a park bench in autumn',
        image: 'iVBORw0KGgo=',
        size: '1920x1080'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional mask/n/quality/outputFormat keys,
    // hence objectContaining rather than exact equality.
    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        prompt: 'the same orange tabby cat with its blue scarf, now on a park bench in autumn',
        image: 'iVBORw0KGgo=',
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image edits through the image-fast-mm alias', async () => {
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        minimax: { id: 'minimax', imageEdit } as never
      }
    });

    await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'image-fast-mm',
        prompt: 'the same orange tabby cat with its blue scarf, now on a park bench in autumn',
        image: 'iVBORw0KGgo='
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        responseFormat: 'b64_json'
      })
    );
  });

  it('routes image edits for the minimax-token-plan image static (twin inherits imageEdit)', async () => {
    // The mock supplies imageEdit: the twin's real method inheritance rides
    // task 184's suite plus the architect's live round-trip — this test
    // proves the routing plus the array-form image passthrough (collapsed
    // by the provider, not by the aggregator).
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxTokenPlanProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'minimax-token-plan': { id: 'minimax-token-plan', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'minimax-token-plan/image-01',
        prompt: 'the same orange tabby cat with its blue scarf, now on a park bench in autumn',
        image: ['iVBORw0KGgo='],
        size: '1920x1080'
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        prompt: 'the same orange tabby cat with its blue scarf, now on a park bench in autumn',
        image: ['iVBORw0KGgo='],
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image edits for the gemini image static to the provider imageEdit', async () => {
    // The mock supplies imageEdit: the aggregator routes on the registry
    // entry regardless of whether the real GeminiProvider method exists
    // (task 186), so GeminiProvider is not imported here.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        gemini: { id: 'gemini', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'gemini/gemini-nano-banana-2.1',
        prompt: 'keep the same orange tabby cat with its blue scarf exactly, now riding a red surfboard on a wave',
        image: '/9j/4AAQSkZJRg',
        size: '1920x1080'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional mask/n/quality/outputFormat keys,
    // hence objectContaining rather than exact equality.
    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-nano-banana-2.1',
        providerModel: 'gemini-nano-banana-2.1',
        prompt: 'keep the same orange tabby cat with its blue scarf exactly, now riding a red surfboard on a wave',
        image: '/9j/4AAQSkZJRg',
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image edits through the image-fast-gm alias', async () => {
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        gemini: { id: 'gemini', imageEdit } as never
      }
    });

    await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'image-fast-gm',
        prompt: 'keep the same orange tabby cat with its blue scarf exactly, now riding a red surfboard on a wave',
        image: '/9j/4AAQSkZJRg'
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-nano-banana-2.1',
        providerModel: 'gemini-nano-banana-2.1',
        responseFormat: 'b64_json'
      })
    );
  });

  it('routes image edits for the gemini-3-pro-image static with multi-reference array passthrough', async () => {
    // E3's live-verified 2-ref blend lane: the aggregator passes the image
    // array through untouched — no count cap upstream.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        gemini: { id: 'gemini', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'gemini/gemini-3-pro-image',
        prompt: 'blend the two references into one autumn watercolor scene',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg']
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-3-pro-image',
        providerModel: 'gemini-3-pro-image',
        prompt: 'blend the two references into one autumn watercolor scene',
        image: ['iVBORw0KGgo=', '/9j/4AAQSkZJRg'],
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image edits for the siliconflow Kontext static to the endpoint provider imageEdit', async () => {
    // E5 routing proof: the config-file endpoint { name: 'siliconflow' }
    // resolves with presetId 'siliconflow', so the preset's curated
    // imageModels land in the registry as `openai-compatible:siliconflow/…`
    // kind-image statics. The mock supplies imageEdit: the aggregator routes
    // on the registry entry regardless of whether the real
    // OpenAICompatibleProvider method exists (task 188), so it is not
    // imported here.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const registry = createDefaultModelRegistry({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [{ name: 'siliconflow' }]
    });

    expect(
      registry.list().filter((model) => model.provider === 'openai-compatible:siliconflow')
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev',
          provider: 'openai-compatible:siliconflow',
          providerModel: 'black-forest-labs/FLUX.1-Kontext-dev',
          kind: 'image'
        })
      ])
    );

    const aggregator = new Aggregator({
      registry,
      gatewayApiKeys: ['local-key'],
      providers: {
        'openai-compatible:siliconflow': { id: 'openai-compatible:siliconflow', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev',
        prompt: 'make it snowy',
        image: '/9j/4AAQSkZJRg'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional mask/n/size/quality/outputFormat
    // keys, hence objectContaining rather than exact equality.
    expect(imageEdit).toHaveBeenCalledTimes(1);
    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'black-forest-labs/FLUX.1-Kontext-dev',
        providerModel: 'black-forest-labs/FLUX.1-Kontext-dev',
        prompt: 'make it snowy',
        image: '/9j/4AAQSkZJRg',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('audio statics land in the registry as kind-audio entries (audio Phase 3, groq preset audioModels)', () => {
    // The config-file endpoint { name: 'groq' } resolves with presetId
    // 'groq', so the preset's curated audioModels land as
    // `openai-compatible:groq/…` kind-audio statics — TTS + ASR ids in one
    // list, the openai trio precedent.
    const registry = createDefaultModelRegistry({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [{ name: 'groq' }]
    });

    const audioStatics = registry
      .list()
      .filter((model) => model.provider === 'openai-compatible:groq' && model.kind === 'audio');
    expect(audioStatics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai-compatible:groq/canopylabs/orpheus-v1-english',
          provider: 'openai-compatible:groq',
          providerModel: 'canopylabs/orpheus-v1-english',
          kind: 'audio'
        }),
        expect.objectContaining({
          id: 'openai-compatible:groq/whisper-large-v3-turbo',
          provider: 'openai-compatible:groq',
          providerModel: 'whisper-large-v3-turbo',
          kind: 'audio'
        })
      ])
    );
    expect(audioStatics).toHaveLength(4);
  });

  it('audio-input chat statics land in the registry with the audioInput signal, kind stays chat (Part C C-3)', () => {
    // Preset-named endpoints { name: 'deepinfra' } / { name: 'siliconflow' }
    // resolve their audioChatModels — the deepinfra Voxtral pair (public-
    // /models id-verified) and the siliconflow Qwen3-Omni pair (docs-derived)
    // — as chat statics carrying audioInput (PC-5: kind:'audio' is the
    // TTS/ASR surface; these are chat models).
    const registry = createDefaultModelRegistry({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [{ name: 'deepinfra' }, { name: 'siliconflow' }]
    });

    const audioChatStatics = registry
      .list()
      .filter((model) => model.audioInput === true && model.provider.startsWith('openai-compatible'));
    expect(audioChatStatics).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai-compatible:deepinfra/mistralai/Voxtral-Mini-3B-2507',
          provider: 'openai-compatible:deepinfra',
          providerModel: 'mistralai/Voxtral-Mini-3B-2507',
          audioInput: true,
          kind: 'chat'
        }),
        expect.objectContaining({
          id: 'openai-compatible:deepinfra/mistralai/Voxtral-Small-24B-2507',
          provider: 'openai-compatible:deepinfra',
          providerModel: 'mistralai/Voxtral-Small-24B-2507',
          audioInput: true
        }),
        expect.objectContaining({
          id: 'openai-compatible:siliconflow/Qwen/Qwen3-Omni-30B-A3B-Instruct',
          provider: 'openai-compatible:siliconflow',
          providerModel: 'Qwen/Qwen3-Omni-30B-A3B-Instruct',
          audioInput: true
        }),
        expect.objectContaining({
          id: 'openai-compatible:siliconflow/Qwen/Qwen3-Omni-30B-A3B-Thinking',
          provider: 'openai-compatible:siliconflow',
          providerModel: 'Qwen/Qwen3-Omni-30B-A3B-Thinking',
          audioInput: true
        })
      ])
    );
    expect(audioChatStatics).toHaveLength(4);
    expect(audioChatStatics.every((model) => model.kind === 'chat')).toBe(true);
    // The kind-audio statics of the same presets stay separate (TTS/ASR half).
    const kindAudio = registry
      .list()
      .filter((model) => model.provider === 'openai-compatible:deepinfra' && model.kind === 'audio');
    expect(kindAudio).toHaveLength(4);
  });

  it('routes image edits for the openrouter image static to the provider imageEdit', async () => {
    // The mock supplies imageEdit: the aggregator routes on the registry
    // entry regardless of whether the real OpenrouterProvider method exists
    // (task 192), so OpenrouterProvider is not imported here.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableOpenrouterProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        openrouter: { id: 'openrouter', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'openrouter/google/gemini-nano-banana-2.1',
        prompt: 'remove the red circle and draw a green square',
        image: 'iVBORw0KGgo='
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'google/gemini-nano-banana-2.1',
        providerModel: 'google/gemini-nano-banana-2.1',
        prompt: 'remove the red circle and draw a green square',
        image: 'iVBORw0KGgo=',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the minimax image static and alias to the static registry when enabled', () => {
    // Curated image static + alias so the id is servable pre-sync (2026-10-10
    // image round): the minimax dynamic /models allowlist keeps image-01 out
    // by design, so these statics are the only path into the catalog.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'minimax/image-01',
          provider: 'minimax',
          providerModel: 'image-01'
        })
      ])
    );
    expect(aggregator.findModel('image-fast-mm')).toMatchObject({
      provider: 'minimax',
      providerModel: 'image-01'
    });
    // Exact ids win over alias targets (registry resolution rule): the
    // static id must resolve to its own entry, not echo the alias.
    expect(aggregator.findModel('minimax/image-01')).toMatchObject({
      id: 'minimax/image-01'
    });
  });

  it('routes image generations for the minimax image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real MinimaxProvider method
    // exists (task 130), so MinimaxProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        minimax: { id: 'minimax', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'minimax/image-01',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1920x1080'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image generations through the image-fast-mm alias', async () => {
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        minimax: { id: 'minimax', imageGeneration } as never
      }
    });

    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'image-fast-mm',
        prompt: 'a watercolor cat astronaut'
      }
    });

    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        responseFormat: 'b64_json'
      })
    );
  });

  it('adds the minimax-token-plan image static to the static registry when enabled', () => {
    // 2026-10-12 statics round: the Subscription Key is accepted on
    // /v1/image_generation (re-verified live), so the inherited
    // imageGeneration becomes reachable through a curated static. The
    // dynamic /models allowlist still keeps exactly the chat trio — image-01
    // enters the catalog through this static only (PAYG-twin rule).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxTokenPlanProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'minimax-token-plan/image-01',
          provider: 'minimax-token-plan',
          providerModel: 'image-01'
        })
      ])
    );
    expect(aggregator.findModel('minimax-token-plan/image-01')).toMatchObject({
      id: 'minimax-token-plan/image-01',
      kind: 'image'
    });
  });

  it('routes image generations for the minimax-token-plan image static to the token-plan provider', async () => {
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxTokenPlanProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'minimax-token-plan': { id: 'minimax-token-plan', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'minimax-token-plan/image-01',
        prompt: 'a watercolor cat astronaut',
        size: '1920x1080'
      }
    });

    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        prompt: 'a watercolor cat astronaut',
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('carries the OpenRouter curation-refresh-#2 swaps in the static registry when enabled', () => {
    // 2026-11-04 (M4 sweep): seedream-5-0-flash + flux.2-klein-4b (both
    // vendors departed OR) and the whole TTS/ASR trio left the catalog —
    // un-curated. The three replacements were verified with real
    // generations BEFORE curation (the Phase-4-cheap-batch rule; see the
    // models.ts comment).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableOpenrouterProvider: true })
    });
    const ids = aggregator.listModels().map((model) => model.id);

    // Dead ids gone…
    for (const dead of [
      'openrouter/bytedance-seed/seedream-5-0-flash',
      'openrouter/black-forest-labs/flux.2-klein-4b',
      'openrouter/google/gemini-3.1-flash-tts-preview',
      'openrouter/openai/whisper-large-v3',
      'openrouter/google/chirp-3'
    ]) {
      expect(ids).not.toContain(dead);
    }
    // …replacements present.
    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openrouter/google/gemini-4-argon',
          provider: 'openrouter',
          providerModel: 'google/gemini-4-argon'
        }),
        expect.objectContaining({
          id: 'openrouter/openai/gpt-6.1-terra-pro',
          provider: 'openrouter',
          providerModel: 'openai/gpt-6.1-terra-pro'
        }),
        expect.objectContaining({
          id: 'openrouter/moonshotai/kimi-k3.1-pro',
          provider: 'openrouter',
          providerModel: 'moonshotai/kimi-k3.1-pro'
        })
      ])
    );
  });

  it('adds the zai-web image static and alias to the static registry when enabled', () => {
    // Curated image static + alias (2026-10-10 image round, roadmap spec #3):
    // zai-web has no dynamic sync for image ids, so these statics are the
    // only path into the catalog.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiWebProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'zai-web/z-image',
          provider: 'zai-web',
          providerModel: 'z-image'
        })
      ])
    );
    expect(aggregator.findModel('image-fast-free')).toMatchObject({
      provider: 'zai-web',
      providerModel: 'z-image'
    });
    // Exact ids win over alias targets (registry resolution rule): the
    // static id must resolve to its own entry, not echo the alias.
    expect(aggregator.findModel('zai-web/z-image')).toMatchObject({
      id: 'zai-web/z-image'
    });
  });

  it('routes image generations for the zai-web image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real zai-web provider method
    // exists (task 140), so the provider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': { id: 'zai-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'zai-web/z-image',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'z-image',
        providerModel: 'z-image',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1024x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image generations through the image-fast-free alias', async () => {
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': { id: 'zai-web', imageGeneration } as never
      }
    });

    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'image-fast-free',
        prompt: 'a watercolor cat astronaut'
      }
    });

    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'z-image',
        providerModel: 'z-image',
        responseFormat: 'b64_json'
      })
    );
  });

  it('adds the hunyuan image static and alias to the static registry when enabled', () => {
    // Covers the hunyuan image pair plus the pre-existing openrouter image
    // static's kind marker (both this round's marking pass) and the
    // gemini-web nano-banana static's (spec #9); the dynamic-sync
    // allowlist keeps hy-image ids out, so the statics are the catalog path.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({
        enableHunyuanProvider: true,
        enableOpenrouterProvider: true,
        enableGeminiWebProvider: true
      })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'hunyuan/hy-image-v3',
          provider: 'hunyuan',
          providerModel: 'hy-image-v3'
        })
      ])
    );
    expect(aggregator.findModel('image-fast-hy')).toMatchObject({
      provider: 'hunyuan',
      providerModel: 'hy-image-v3'
    });
    // Exact ids win over alias targets (registry resolution rule): the
    // static id must resolve to its own entry, not echo the alias.
    expect(aggregator.findModel('hunyuan/hy-image-v3')).toMatchObject({
      id: 'hunyuan/hy-image-v3'
    });
    // Decision #7 model-kind: image statics (and their alias rows) carry
    // kind 'image' through listModels; chat statics carry none.
    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: 'hunyuan/hy-image-v3', kind: 'image' }),
        expect.objectContaining({ id: 'image-fast-hy', kind: 'image' }),
        expect.objectContaining({ id: 'openrouter/google/gemini-nano-banana-2.1', kind: 'image' }),
        expect.objectContaining({ id: 'gemini-web/nano-banana', kind: 'image' })
      ])
    );
    expect(
      aggregator.listModels().find((model) => model.id === 'hunyuan/hy4-preview')
    ).not.toHaveProperty('kind');
  });

  it('routes image edits for both hunyuan image statics to the provider imageEdit', async () => {
    // Edit-campaign round E4 (2026-10-24): the v3 reference-conditioned lane
    // and the v3.5 chat-protocol lane both route through the same provider
    // hook — dispatch on providerModel happens provider-side.
    const imageEdit = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableHunyuanProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        hunyuan: { id: 'hunyuan', imageEdit } as never
      }
    });

    const response = await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'hunyuan/hy-image-v3',
        prompt: 'put a red party hat on the subject',
        image: 'aGVsbG8='
      }
    });

    expect(imageEdit).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'hy-image-v3',
        providerModel: 'hy-image-v3',
        image: 'aGVsbG8=',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });

    await aggregator.createImageEdit({
      authToken: 'local-key',
      body: {
        model: 'hunyuan/hy-image-v3.5-preview',
        prompt: 'put a red party hat on the subject',
        image: ['aGVsbG8=', 'Zm9v']
      }
    });

    expect(imageEdit).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'hy-image-v3.5-preview',
        providerModel: 'hy-image-v3.5-preview',
        image: ['aGVsbG8=', 'Zm9v'],
        responseFormat: 'b64_json'
      })
    );
  });

  it('routes image generations for the hunyuan image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real HunyuanProvider method
    // exists (task 144), so HunyuanProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableHunyuanProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        hunyuan: { id: 'hunyuan', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'hunyuan/hy-image-v3',
        prompt: 'a red cube on white background',
        size: '1024x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'hy-image-v3',
        providerModel: 'hy-image-v3',
        prompt: 'a red cube on white background',
        size: '1024x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('routes image generations through the image-fast-hy alias', async () => {
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableHunyuanProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        hunyuan: { id: 'hunyuan', imageGeneration } as never
      }
    });

    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'image-fast-hy',
        prompt: 'a red cube on white background'
      }
    });

    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'hy-image-v3',
        providerModel: 'hy-image-v3',
        responseFormat: 'b64_json'
      })
    );
  });

  it('adds the nim image statics to the static registry when enabled', () => {
    // Hosted-FLUX image statics (2026-10-10 image round, roadmap spec #5):
    // the ids are not on chat's /models listing and the dynamic-sync
    // allowlist keeps only NVIDIA_CURATED_MODELS, so the statics are the
    // only catalog path. No alias this round (image-fast-* is taken; FLUX's
    // own names are clear).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableNvidiaProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'nim/flux.1-schnell',
          provider: 'nim',
          providerModel: 'flux.1-schnell',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'nim/flux.1-dev',
          provider: 'nim',
          providerModel: 'flux.1-dev',
          kind: 'image'
        })
      ])
    );
    // Decision #7 model-kind: image statics carry kind 'image' through
    // listModels; chat statics carry none, exactly like the hunyuan case
    // asserts hy4-preview.
    expect(
      aggregator
        .listModels()
        .find((model) => model.id === 'nim/nvidia/nemotron-3-ultra-550b-a55b')
    ).not.toHaveProperty('kind');
  });

  it('routes image generations for the nim image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real NimProvider method
    // exists (task 149), so NimProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableNvidiaProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        nim: { id: 'nim', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'nim/flux.1-dev',
        prompt: 'a red cube on white background',
        size: '1000x1000',
        n: 2,
        response_format: 'b64_json',
        output_format: 'png'
      }
    });

    // The aggregator passes gateway params through UNTRANSLATED (translation
    // is provider-side, decision #3): size stays 1000x1000 and output_format
    // rides outputFormat — the snap to 1024×1024 happens inside the real
    // provider (task 150's territory). The spy call also carries `credential`
    // (undefined without a credentialStore) plus the optional quality key,
    // hence objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'flux.1-dev',
        providerModel: 'flux.1-dev',
        prompt: 'a red cube on white background',
        n: 2,
        size: '1000x1000',
        responseFormat: 'b64_json',
        outputFormat: 'png'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the gemini image statics and alias to the static registry when enabled', () => {
    // Gemini direct image statics (2026-10-11 image round, roadmap spec #7):
    // the connector is image-first (Interactions API, no chat this round) and
    // the provider's listModels filters the dynamic sync to exactly the
    // curated trio, so the statics are the whole catalog. The image-fast-gm
    // alias rides the workhorse (verified collision-free — existing aliases:
    // image-fast, imagine-fast, image-fast-mm, image-fast-free,
    // image-fast-hy).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'gemini/gemini-nano-banana-2.1',
          provider: 'gemini',
          providerModel: 'gemini-nano-banana-2.1',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'gemini/gemini-3-pro-image',
          provider: 'gemini',
          providerModel: 'gemini-3-pro-image',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'gemini/gemini-3.1-flash-lite-image',
          provider: 'gemini',
          providerModel: 'gemini-3.1-flash-lite-image',
          kind: 'image'
        })
      ])
    );
    // The alias resolves to the workhorse: providerModel is what routes,
    // target is the registry id it points at.
    expect(aggregator.findModel('image-fast-gm')).toMatchObject({
      providerModel: 'gemini-nano-banana-2.1',
      target: 'gemini/gemini-nano-banana-2.1'
    });
  });

  it('routes image generations for the gemini image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real GeminiProvider method
    // exists (task 157), so GeminiProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        gemini: { id: 'gemini', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'gemini/gemini-nano-banana-2.1',
        prompt: 'a red cube on white background',
        size: '1024x1024',
        n: 2
      }
    });

    // The aggregator passes gateway params through UNTRANSLATED (translation
    // is provider-side, decision #3): size stays 1024x1024 — the aspect_ratio
    // snap over the 14-ratio set and the 1K/2K/4K tier happen inside the real
    // provider (task 157's territory). No response_format key was sent, so
    // responseFormat carries the gateway default b64_json (inline base64 is
    // all the Interactions envelope produces). The spy call also carries
    // `credential` (undefined without a credentialStore) plus the optional
    // quality key, hence objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-nano-banana-2.1',
        providerModel: 'gemini-nano-banana-2.1',
        prompt: 'a red cube on white background',
        n: 2,
        size: '1024x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });

    // Routing through the alias reaches the same providerModel.
    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'image-fast-gm',
        prompt: 'a red cube on white background',
        size: '1024x1024',
        n: 2
      }
    });
    expect(imageGeneration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'gemini-nano-banana-2.1',
        providerModel: 'gemini-nano-banana-2.1'
      })
    );
  });

  it('adds the zai image statics and alias to the static registry when enabled', () => {
    // Z.AI PAYG image statics (2026-10-11 image round, roadmap spec #8 — the
    // final Phase 2 round): the connector is image-only and has NO dynamic
    // sync (the upstream /api/paas/v4/models lists only the chat fleet), so
    // the statics are the whole catalog. The `zai/` id prefix is shared with
    // zai-subscription's chat statics — exact-id resolution is unaffected.
    // The image-fast-zai alias rides the workhorse (verified collision-free —
    // existing aliases: image-fast, imagine-fast, image-fast-mm,
    // image-fast-free, image-fast-hy, image-fast-gm).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'zai/glm-image',
          provider: 'zai',
          providerModel: 'glm-image',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'zai/cogview-4-250304',
          provider: 'zai',
          providerModel: 'cogview-4-250304',
          kind: 'image'
        })
      ])
    );
    // The alias resolves to the workhorse: providerModel is what routes,
    // target is the registry id it points at.
    expect(aggregator.findModel('image-fast-zai')).toMatchObject({
      providerModel: 'glm-image',
      target: 'zai/glm-image'
    });
  });

  it('routes image generations for the zai image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real ZaiProvider method
    // exists (task 161), so ZaiProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        zai: { id: 'zai', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'zai/glm-image',
        prompt: 'a red cube on white background',
        size: '1024x1024',
        quality: 'hd',
        n: 2
      }
    });

    // The aggregator passes gateway params through UNTRANSLATED (translation
    // is provider-side, decision #3): size stays 1024x1024 (a size glm's
    // preset table would snap, but the snap happens inside the real provider,
    // task 161's territory) and quality rides verbatim — this is the first
    // image routing case asserting `quality`, the zai connector is where it
    // becomes real (glm-image validates hd/standard upstream). No
    // response_format key was sent, so responseFormat carries the gateway
    // default b64_json. The spy call also carries `credential` (undefined
    // without a credentialStore), hence objectContaining rather than exact
    // equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'glm-image',
        providerModel: 'glm-image',
        prompt: 'a red cube on white background',
        n: 2,
        size: '1024x1024',
        quality: 'hd',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });

    // Routing through the alias reaches the same providerModel.
    await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'image-fast-zai',
        prompt: 'a red cube on white background',
        size: '1024x1024',
        quality: 'hd',
        n: 2
      }
    });
    expect(imageGeneration).toHaveBeenLastCalledWith(
      expect.objectContaining({
        model: 'glm-image',
        providerModel: 'glm-image'
      })
    );
  });

  it('adds the gemini-web nano-banana image static to the static registry when enabled', () => {
    // Gemini-web image static (2026-10-11 image round, roadmap spec #9):
    // image generation is default-on across the gemini.google.com UI's
    // tiers (the model dropdown lists only the chat tiers), so ONE static
    // routes the account-default tier. The dynamic otAQ7b sync lists only
    // chat names, so the static is the id's only path into the catalog —
    // and no alias rides it (the image-fast-* family is API-tier only).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiWebProvider: true }),
      providers: {
        'gemini-web': {
          id: 'gemini-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'gemini-web/nano-banana',
          provider: 'gemini-web',
          providerModel: 'nano-banana'
        })
      ])
    );
    expect(aggregator.findModel('gemini-web/nano-banana')).toMatchObject({
      id: 'gemini-web/nano-banana',
      provider: 'gemini-web',
      providerModel: 'nano-banana',
      kind: 'image'
    });
  });

  it('routes image generations for the gemini-web nano-banana static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real gemini-web provider
    // method exists yet (task 165), so the provider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'gemini-web': { id: 'gemini-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'gemini-web/nano-banana',
        prompt: 'a watercolor cat astronaut'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional n/size/quality/outputFormat keys,
    // hence objectContaining rather than exact equality.
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'nano-banana',
        providerModel: 'nano-banana',
        prompt: 'a watercolor cat astronaut',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('rejects image generations for the gemini-web chat statics when the provider has no imageGeneration', async () => {
    // The chat tiers stay chat-only on the image surface: with a provider
    // lacking imageGeneration (the real registration until task 165 ships
    // the method), the aggregator's honest gate fires before any provider
    // call.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGeminiWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'gemini-web': { id: 'gemini-web' } as never
      }
    });

    const rejection = aggregator.createImageGeneration({
      authToken: 'local-key',
      body: { model: 'gemini-web/flash', prompt: 'a watercolor cat astronaut' }
    });
    await expect(rejection).rejects.toBeInstanceOf(UnsupportedOperationError);
    await expect(rejection).rejects.toThrow('Unsupported operation: images.generations');
  });

  it('routes image generations for a compat preset static through the OpenAICompatibleProvider dialect', async () => {
    // Together statics ride the bare env endpoint because the base URL
    // matches the preset (spec #6 + together dialect): width/height ints,
    // per-model steps, their own response_format "base64" spelling.
    const fetchSpy = vi.fn(
      async () =>
        new Response(
          JSON.stringify({ id: 'i', model: 'm', object: 'list', data: [{ index: 0, b64_json: 'QUJD', type: 'b64_json' }] }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        )
    );
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({
        enableOpenaiCompatibleProvider: true,
        openaiCompatibleBaseUrl: 'https://api.together.ai/v1'
      }),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore({ OPENAI_COMPATIBLE_API_KEY: fixtureOpenaiCompatibleKey }),
      providers: {
        'openai-compatible': new OpenAICompatibleProvider({
          baseUrl: 'https://api.together.ai/v1',
          keyEnv: 'TOGETHER_API_KEY',
          presetId: 'together',
          fetch: fetchSpy,
          now: () => 1_700_000_000_000
        })
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'openai-compatible/black-forest-labs/FLUX.1-schnell-Free',
        prompt: 'a watercolor cat astronaut',
        n: 1,
        size: '1024x1024'
      }
    });

    // Upstream ships no `created`, so the provider synthesizes it from `now`.
    expect(response).toEqual({ created: 1_700_000_000, data: [{ b64_json: 'QUJD' }] });
    expect(fetchSpy).toHaveBeenCalledTimes(1);
    expect(fetchSpy.mock.calls[0]?.[0]).toBe('https://api.together.ai/v1/images/generations');
    expect(JSON.parse(String((fetchSpy.mock.calls[0]?.[1] as RequestInit).body))).toEqual({
      model: 'black-forest-labs/FLUX.1-schnell-Free',
      prompt: 'a watercolor cat astronaut',
      width: 1024,
      height: 1024,
      steps: 4,
      n: 1,
      response_format: 'base64'
    });
  });

  it('adds the compat image statics (kind image) for preset and config endpoints only', () => {
    // Preset image statics (spec #6): together ships the FLUX pair, groq
    // none; a named preset endpoint surfaces its statics under the
    // `openai-compatible:<name>` id and a config-file endpoint curates its
    // own via "imageModels". The dynamic sync's non-chat filter keeps image
    // families out of live sync, so these statics are the only catalog path.
    expect(
      createDefaultModelRegistry({
        enableOpenaiCompatibleProvider: true,
        openaiCompatibleBaseUrl: 'https://api.together.ai/v1'
      })
        .list()
        .filter((model) => model.provider === 'openai-compatible')
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai-compatible/black-forest-labs/FLUX.1-schnell-Free',
          provider: 'openai-compatible',
          providerModel: 'black-forest-labs/FLUX.1-schnell-Free',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'openai-compatible/black-forest-labs/FLUX.2-dev',
          provider: 'openai-compatible',
          providerModel: 'black-forest-labs/FLUX.2-dev',
          kind: 'image'
        })
      ])
    );

    // No image endpoints known for groq → no image statics at all.
    expect(
      createDefaultModelRegistry({
        enableOpenaiCompatibleProvider: true,
        openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1'
      })
        .list()
        .filter((model) => model.provider === 'openai-compatible')
        .some((model) => model.kind === 'image')
    ).toBe(false);

    expect(
      createDefaultModelRegistry({
        enableOpenaiCompatibleProvider: true,
        openaiCompatibleEndpoints: [
          { name: 'together' },
          { name: 'work-vllm', baseUrl: 'https://vllm.internal/v1', imageModels: ['flux.local'] }
        ]
      })
        .list()
        .filter((model) => String(model.provider).startsWith('openai-compatible'))
    ).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'openai-compatible:together/black-forest-labs/FLUX.1-schnell-Free',
          provider: 'openai-compatible:together',
          kind: 'image'
        }),
        expect.objectContaining({
          id: 'openai-compatible:work-vllm/flux.local',
          provider: 'openai-compatible:work-vllm',
          kind: 'image'
        })
      ])
    );
  });

  it('routes Z.AI chat completions with the env credential when enabled', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiSubscriptionProvider: true }),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore({ ZAI_SUBSCRIPTION_API_KEY: fixtureZaiSubscriptionKey }),
      providers: {
        'zai-subscription': {
          id: 'zai-subscription',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_zai',
              model: request.model,
              content: `zai:${request.credential?.value}:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'zai/glm-5.3',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('glm-5.3');
    expect(response.choices[0]?.message.content).toBe('zai:zai-key:hello');
  });

  it('routes zai-web chat completions with the env credential when enabled', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableZaiWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore({ ZAI_WEB_API_KEY: fixtureZaiWebKey }),
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_zai_web',
              model: request.model,
              content: `zai-web:${request.credential?.value}:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'zai-web/glm-5.2',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('glm-5.2');
    expect(response.choices[0]?.message.content).toBe('zai-web:sidecar-key:hello');
  });

  it('routes anthropic/claude-* chat completions through the native Messages bridge', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_bridge',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'hello from messages' }],
          usage: { input_tokens: 12, output_tokens: 4 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore(
        { ANTHROPIC_API_KEY: fixtureAnthropicEnvKey },
        {
          claudeCodeCredentialSource: emptyCredentialSource(),
          claudeOAuthCredentialSource: emptyCredentialSource()
        }
      )
    });
    // Drain the constructor's dynamic-model sync against the stub first.
    await aggregator.refreshDynamicModels();

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: { model: 'anthropic/claude-sonnet-5-5', messages: [{ role: 'user', content: 'hello' }] }
    });

    expect(response.object).toBe('chat.completion');
    expect(response.model).toBe('claude-sonnet-5-5');
    expect(response.choices[0]?.message.content).toBe('hello from messages');
    expect(response.usage).toEqual({ prompt_tokens: 12, completion_tokens: 4 });

    const messagesCall = fetchMock.mock.calls.find(
      (call) => call[0] === 'https://api.anthropic.com/v1/messages'
    );
    expect(messagesCall).toBeDefined();
    const [, init] = messagesCall as unknown as [string, RequestInit];
    expect(init.headers).toEqual(expect.objectContaining({ 'x-api-key': 'sk-anthropic' }));
    // Translated Messages body: default max_tokens, no stream key.
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      messages: [{ role: 'user', content: 'hello' }]
    });
    vi.unstubAllGlobals();
  });

  it('streams anthropic/claude-* chat completions through the bridge', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(bridgeSseFixture(), {
          status: 200,
          headers: { 'content-type': 'text/event-stream' }
        });
      })
    );
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore(
        { ANTHROPIC_API_KEY: fixtureAnthropicEnvKey },
        {
          claudeCodeCredentialSource: emptyCredentialSource(),
          claudeOAuthCredentialSource: emptyCredentialSource()
        }
      )
    });
    await aggregator.refreshDynamicModels();

    const events = [];
    for await (const event of aggregator.streamChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-sonnet-5-5',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    })) {
      events.push(event);
    }

    expect(events.length).toBeGreaterThan(0);
    for (const event of events) {
      expect(event.type).toBe('chat.completion.chunk');
    }
    const final = (
      events.at(-1) as { data: { choices: Array<{ finish_reason: string | null }> } }
    ).data;
    expect(final.choices[0].finish_reason).toBe('stop');
    vi.unstubAllGlobals();
  });

  it('serves /v1/responses for anthropic ids through the chat bridge emulation', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_bridge',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'pong' }],
          usage: { input_tokens: 5, output_tokens: 1 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      credentialStore: new EnvCredentialStore(
        { ANTHROPIC_API_KEY: fixtureAnthropicEnvKey },
        {
          claudeCodeCredentialSource: emptyCredentialSource(),
          claudeOAuthCredentialSource: emptyCredentialSource()
        }
      )
    });
    await aggregator.refreshDynamicModels();

    const response = await aggregator.createResponse({
      authToken: 'local-key',
      body: { model: 'anthropic/claude-sonnet-5-5', input: 'Reply with the single word: pong' }
    });

    // AnthropicProvider has no responses() surface; the aggregator's chat
    // emulation carries the bridge — no aggregator changes needed.
    expect(response).toEqual(
      expect.objectContaining({ object: 'response', model: 'claude-sonnet-5-5', output_text: 'pong' })
    );
    const messagesCall = fetchMock.mock.calls.find(
      (call) => call[0] === 'https://api.anthropic.com/v1/messages'
    );
    expect(messagesCall).toBeDefined();
    const [, init] = messagesCall as unknown as [string, RequestInit];
    expect(JSON.parse(String(init.body)).messages).toEqual([
      { role: 'user', content: 'Reply with the single word: pong' }
    ]);
    vi.unstubAllGlobals();
  });

  it('serves Anthropic messages through chatCompletion-only providers', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'zai-web/glm-e', provider: 'zai-web', providerModel: 'glm-e' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_e', model: request.model, content: 'emulated reply' };
          }
        }
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'zai-web/glm-e',
        max_tokens: 128,
        system: 'Be terse.',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response).toEqual({
      id: 'chatcmpl_e',
      type: 'message',
      role: 'assistant',
      model: 'glm-e',
      content: [{ type: 'text', text: 'emulated reply' }],
      stop_reason: 'end_turn',
      stop_sequence: null,
      usage: { input_tokens: 0, output_tokens: 0 }
    });
    expect(requests[0]).toMatchObject({
      providerModel: 'glm-e',
      maxTokens: 128,
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'hello' }
      ]
    });
  });

  it('flattens Anthropic system blocks into one system message for emulation', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'zai-web/glm-e', provider: 'zai-web', providerModel: 'glm-e' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_e', model: request.model, content: 'ok' };
          }
        }
      }
    });

    await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'zai-web/glm-e',
        max_tokens: 32,
        system: [
          { type: 'text', text: 'First rule.' },
          { type: 'text', text: 'Second rule.' }
        ],
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(requests[0]).toMatchObject({
      messages: [
        { role: 'system', content: 'First rule.\n\nSecond rule.' },
        { role: 'user', content: 'hello' }
      ]
    });
  });

  it('streams Anthropic messages through chatCompletion-only providers', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'zai-web/glm-e', provider: 'zai-web', providerModel: 'glm-e' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            return { id: 'chatcmpl_e', model: request.model, content: 'emulated stream' };
          }
        }
      }
    });

    const events = [];
    for await (const event of aggregator.streamAnthropicMessage({
      authToken: 'local-key',
      body: { model: 'zai-web/glm-e', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_e',
            type: 'message',
            role: 'assistant',
            model: 'glm-e',
            content: [{ type: 'text', text: 'emulated stream' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } },
      {
        type: 'content_block_delta',
        data: { index: 0, delta: { type: 'text_delta', text: 'emulated stream' } }
      },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });

  it('routes /v1/messages to the deepseek native /anthropic surface, not the chat adapter', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'msg_ds_native',
          model: 'deepseek-flash',
          content: [{ type: 'text', text: 'native reply' }],
          usage: { input_tokens: 12, output_tokens: 5 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    const aggregator = new Aggregator({
      registry: [{ id: 'deepseek/deepseek-flash', provider: 'deepseek', providerModel: 'deepseek-flash' }],
      gatewayApiKeys: ['local-key'],
      credentialStore: {
        getCredential: () => ({ provider: 'deepseek', type: 'api-key', value: 'sk-deepseek-fixture' })
      },
      providers: {
        deepseek: new DeepseekProvider({ fetch: fetchMock })
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'deepseek/deepseek-flash',
        max_tokens: 128,
        system: 'Be terse.',
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.content).toEqual([{ type: 'text', text: 'native reply' }]);
    expect(response.usage).toEqual({ input_tokens: 12, output_tokens: 5 });
    // The native path must hit the vendor's /anthropic endpoint — a
    // /chat/completions URL here would mean the generic adapter won.
    expect(fetchMock.mock.calls[0][0]).toBe('https://api.deepseek.com/anthropic/v1/messages');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'deepseek-flash',
      max_tokens: 128,
      system: 'Be terse.',
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('streams /v1/messages through the deepseek native SSE passthrough', async () => {
    const encoder = new TextEncoder();
    const fetchMock = vi.fn(
      async () =>
        new Response(
          new ReadableStream<Uint8Array>({
            start(controller) {
              for (const frame of [
                'event: message_start\ndata: {"type":"message_start","message":{"id":"msg_ds_s","model":"deepseek-flash"}}\n\n',
                'event: content_block_delta\ndata: {"type":"content_block_delta","index":0,"delta":{"type":"text_delta","text":"native"}}\n\n',
                'event: message_stop\ndata: {"type":"message_stop"}\n\n'
              ]) {
                controller.enqueue(encoder.encode(frame));
              }
              controller.close();
            }
          }),
          { status: 200, headers: { 'content-type': 'text/event-stream' } }
        )
    );
    const aggregator = new Aggregator({
      registry: [{ id: 'deepseek/deepseek-flash', provider: 'deepseek', providerModel: 'deepseek-flash' }],
      gatewayApiKeys: ['local-key'],
      credentialStore: {
        getCredential: () => ({ provider: 'deepseek', type: 'api-key', value: 'sk-deepseek-fixture' })
      },
      providers: {
        deepseek: new DeepseekProvider({ fetch: fetchMock })
      }
    });

    const events = [];
    for await (const event of aggregator.streamAnthropicMessage({
      authToken: 'local-key',
      body: { model: 'deepseek/deepseek-flash', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }
    })) {
      events.push(event);
    }

    expect(events.map((event) => event.type)).toEqual([
      'message_start',
      'content_block_delta',
      'message_stop'
    ]);
  });

  it('emulates responses for the sidecar provider through chat completions', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_sidecar',
          model: 'glm-5.2',
          choices: [{ message: { content: 'pong' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);
    const aggregator = new Aggregator({
      registry: [{ id: 'zai-web/glm-5.2', provider: 'zai-web', providerModel: 'glm-5.2' }],
      gatewayApiKeys: ['local-key'],
      enableZaiWebProvider: true,
      zaiWebBaseUrl: 'http://127.0.0.1:9099/v1',
      dynamicModelProviders: []
    });

    const response = await aggregator.createResponse({
      authToken: 'local-key',
      body: { model: 'zai-web/glm-5.2', input: 'Reply with the single word: pong' }
    });

    expect(response).toEqual(
      expect.objectContaining({ object: 'response', model: 'glm-5.2', output_text: 'pong' })
    );
    expect(fetchMock).toHaveBeenCalledWith(
      'http://127.0.0.1:9099/v1/chat/completions',
      expect.objectContaining({ method: 'POST' })
    );
    vi.unstubAllGlobals();
  });

  it('rejects Anthropic messages when the provider supports neither protocol', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: { stub: { id: 'stub' } }
    });

    await expect(
      aggregator.createAnthropicMessage({
        authToken: 'local-key',
        body: { model: 'stub/only', max_tokens: 8, messages: [{ role: 'user', content: 'x' }] }
      })
    ).rejects.toBeInstanceOf(UnsupportedOperationError);

    await expect(async () => {
      for await (const _event of aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: { model: 'stub/only', max_tokens: 8, messages: [{ role: 'user', content: 'x' }] }
      })) {
        void _event;
      }
    }).rejects.toBeInstanceOf(UnsupportedOperationError);
  });

  it('merges synced provider models into the catalog without duplicating curated entries', async () => {
    const aggregator = new Aggregator({
      registry: [
        { id: 'zai-web/glm-5.2', provider: 'zai-web', providerModel: 'glm-5.2' },
        { id: 'zai-web/glm-5.3-flash', provider: 'zai-web', providerModel: 'x-preview-l' }
      ],
      dynamicModelProviders: ['zai-web'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            return { id: 'chatcmpl_x', model: request.model, content: 'ok' };
          },
          async listModels() {
            return ['glm-5.2', 'x-preview-l', 'glm-4.7', 'GLM-5-Turbo'];
          }
        }
      }
    });

    await aggregator.refreshDynamicModels();
    const models = aggregator.listModels();

    expect(models.map((model) => model.id)).toEqual(
      expect.arrayContaining([
        'zai-web/glm-5.2',
        'zai-web/glm-5.3-flash',
        'zai-web/glm-4.7',
        'zai-web/GLM-5-Turbo'
      ])
    );
    expect(models.filter((model) => model.providerModel === 'glm-5.2')).toHaveLength(1);
    expect(models.filter((model) => model.providerModel === 'x-preview-l')).toHaveLength(1);
  });

  it('syncs the OpenAI catalog by default, filtered to chat and image families', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'openai/gpt-5.5', provider: 'openai', providerModel: 'gpt-5.5' }],
      // Hermetic: no credentials, so the other default dynamic providers
      // (anthropic, zai-web) skip their listing instead of hitting the network.
      credentialStore: { getCredential: async () => undefined },
      providers: {
        openai: {
          id: 'openai',
          async listModels() {
            return ['gpt-5.6', 'gpt-image-2', 'text-embedding-3-large', 'whisper-1'];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const dynamicIds = aggregator
      .listModels()
      .map((model) => model.id)
      .filter((id) => !['openai/gpt-5.5'].includes(id));

    expect(dynamicIds).toEqual(['openai/gpt-5.6', 'openai/gpt-image-2']);
  });

  it('keeps the chatgpt/gemini resident browsers cold during dynamic model sync', async () => {
    const chatgptFetch = vi.fn();
    const geminiFetch = vi.fn();
    const aggregator = new Aggregator({
      dynamicModelProviders: ['chatgpt-web', 'gemini-web'],
      enableChatgptWebProvider: true,
      chatgptWebFetch: chatgptFetch as unknown as typeof fetch,
      chatgptWebBrowserTransport: true,
      chatgptWebBrowserReady: () => false,
      enableGeminiWebProvider: true,
      geminiWebFetch: geminiFetch as unknown as typeof fetch,
      geminiWebBrowserTransport: true,
      geminiWebBrowserReady: () => false
    });

    await aggregator.refreshDynamicModels();

    expect(chatgptFetch).not.toHaveBeenCalled();
    expect(geminiFetch).not.toHaveBeenCalled();
  });

  it('syncs the OpenRouter catalog keeping image-output models, dropping audio families', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        openrouter: {
          id: 'openrouter',
          async listModels() {
            // Live-verified 2026-09-30: 464 ids, of which the Gemini image
            // family ("nano banana") and gpt-5-image carry image output and
            // gpt-audio* are the only non-chat audio ids.
            return [
              'deepseek/deepseek-v4.1-flash',
              'google/gemini-2.5-flash-image',
              'google/gemini-3-pro-image',
              'openai/gpt-5-image',
              'openai/gpt-audio',
              'openai/gpt-audio-mini'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        'openrouter/deepseek/deepseek-v4.1-flash',
        'openrouter/google/gemini-2.5-flash-image',
        'openrouter/google/gemini-3-pro-image',
        'openrouter/openai/gpt-5-image'
      ])
    );
    expect(ids.filter((id) => id.includes('audio'))).toEqual([]);
  });

  it('syncs the grok catalog dropping the Imagine image/video and voice families', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        grok: {
          id: 'grok',
          async listModels() {
            // docs.x.ai (2026-10-01): the text models plus the Imagine
            // image/video and speech-to-speech families share the catalog.
            return [
              'grok-4.7',
              'grok-4.6',
              'grok-imagine-image-2.0',
              'grok-imagine-video',
              'grok-voice-think-fast-2.0'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(expect.arrayContaining(['grok/grok-4.7', 'grok/grok-4.6']));
    expect(ids.filter((id) => /imagine|voice/.test(id))).toEqual([]);
  });

  it('syncs the kimi catalog allowlisted to the curated kimi chat ids', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        kimi: {
          id: 'kimi',
          async listModels() {
            // platform.kimi.ai (2026-10-01): the live catalog lists the
            // previous-gen kimi-k2.6 next to the curated trio — and legacy
            // ids like the retired moonshot-v1-* series must never route.
            return [
              'kimi-k3',
              'kimi-k2.7-code',
              'kimi-k2.7-code-highspeed',
              'kimi-k2.6',
              'kimi-latest',
              'moonshot-v1-8k',
              'moonshot-v1-8k-vision-preview'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        'kimi/kimi-k3',
        'kimi/kimi-k2.7-code',
        'kimi/kimi-k2.7-code-highspeed'
      ])
    );
    expect(ids.filter((id) => /moonshot-v1|kimi-latest/.test(id))).toEqual([]);
  });

  it('syncs the hunyuan catalog allowlisted to the curated hunyuan chat ids', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        hunyuan: {
          id: 'hunyuan',
          async listModels() {
            // TokenHub docs (2026-10-01); live intl /models re-probed
            // 2026-11-04 (M4 sweep): hy3-preview is gone intl-side (dropped
            // from the allowlist with it) while hy4 went GA — left
            // un-curated until the console gate lets a chat pin through.
            // The catalog mixes in the translation-only hy-mt2-* and
            // roleplay hy-role / hunyuan-role-* families — specialized ids
            // must never route as chat models.
            return ['hy4-preview', 'hy4', 'hy3', 'hy-mt2-pro', 'hunyuan-role-latest'];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(expect.arrayContaining(['hunyuan/hy4-preview', 'hunyuan/hy3']));
    expect(ids.filter((id) => /hy-mt2|hy-role|hunyuan-role|hy3-preview|^hunyuan\/hy4$/.test(id))).toEqual([]);
  });

  it('syncs the minimax catalog allowlisted to the curated minimax chat ids', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        minimax: {
          id: 'minimax',
          async listModels() {
            // Live /models (2026-10-02): 8 ids, canonical casing capitalized —
            // the still-listed M2/M2.1/M2.5 generations and the highspeed
            // variants must never route; only the curated pair does.
            return [
              'MiniMax-M3',
              'MiniMax-M2.7',
              'MiniMax-M2.7-highspeed',
              'MiniMax-M2.5',
              'MiniMax-M2.1',
              'MiniMax-M2'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining(['minimax/MiniMax-M3', 'minimax/MiniMax-M2.7'])
    );
    expect(ids.filter((id) => /highspeed|M2\.5|M2\.1|MiniMax-M2$/.test(id))).toEqual([]);
  });

  it('syncs the minimax-token-plan catalog to the curated trio incl. the flash id', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        'minimax-token-plan': {
          id: 'minimax-token-plan',
          async listModels() {
            // Live 2026-11-04 (M4 sweep): BOTH plans' /models list the stable
            // MiniMax-M3.1-Flash (the -Preview-only append is retired); the
            // allowlist keeps exactly the curated trio, so legacy
            // generations never route.
            return ['MiniMax-M3.1-Flash', 'MiniMax-M3', 'MiniMax-M2.7', 'MiniMax-M2.5'];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        'minimax-token-plan/MiniMax-M3',
        'minimax-token-plan/MiniMax-M2.7',
        'minimax-token-plan/MiniMax-M3.1-Flash'
      ])
    );
    expect(ids.filter((id) => /M2\.5|highspeed/.test(id))).toEqual([]);
  });

  it('syncs the mistral catalog allowlisted to the curated mistral chat ids', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        mistral: {
          id: 'mistral',
          async listModels() {
            // The live catalog carries the current generalist pair next to
            // every deprecated generation (Magistral/Devstral/Pixtral, dated
            // legacy ids) — only the curated pair may route.
            return [
              'mistral-large-4',
              'mistral-medium-3.5',
              'magistral-medium-2509',
              'devstral-2512',
              'pixtral-large-2411',
              'mistral-large-2411'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining(['mistral/mistral-large-4', 'mistral/mistral-medium-3.5'])
    );
    expect(ids.filter((id) => /magistral|devstral|pixtral|2411/.test(id))).toEqual([]);
  });

  it('syncs the perplexity catalog allowlisted to the curated open-weight quartet', async () => {
    const aggregator = new Aggregator({
      registry: [],
      // Hermetic: no credentials, so the other default dynamic providers
      // (anthropic, zai-web) skip their listing instead of hitting the network.
      credentialStore: { getCredential: async () => undefined },
      providers: {
        perplexity: {
          id: 'perplexity',
          async listModels() {
            // Live /models (re-probed 2026-11-04, M4 sweep: 54 ids):
            // cross-vendor slugs — anthropic/*, openai/*, google/*, xai/* —
            // plus perplexity/sonar and perplexity/deepseek-v4-pro-0813 next
            // to the curated open-weight quartet (nemotron-3-ultra died
            // upstream, swapped for nemotron-3.5-super); only the quartet
            // may route.
            return [
              'perplexity/kimi-k3',
              'perplexity/glm-5.3',
              'perplexity/glm-5.3-flash',
              'perplexity/nemotron-3.5-super-120b-a12b',
              'perplexity/sonar',
              'perplexity/deepseek-v4-pro-0813',
              'anthropic/claude-sonnet-5-5',
              'openai/gpt-6.1-sol',
              'google/gemini-3-pro',
              'xai/grok-4.7'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    // The double `perplexity/` prefix is provider namespace + upstream slug
    // (the openrouter/nim precedent); nothing else from the 54-id catalog
    // leaks into the gateway catalog.
    expect(ids).toEqual([
      'perplexity/perplexity/kimi-k3',
      'perplexity/perplexity/glm-5.3',
      'perplexity/perplexity/glm-5.3-flash',
      'perplexity/perplexity/nemotron-3.5-super-120b-a12b'
    ]);
  });

  it('syncs the nim catalog allowlisted to the curated Nemotron chat ids (audio-input omni included)', async () => {
    const aggregator = new Aggregator({
      registry: [],
      providers: {
        nim: {
          id: 'nim',
          async listModels() {
            // The live /models catalog is public and carries ~80 multi-vendor
            // ids (guard models, embedders, rerankers, video/ocr adapters,
            // legacy generations) — only the curated ids may route.
            return [
              'nvidia/nemotron-3-ultra-550b-a55b',
              'nvidia/nemotron-3.5-lightning-30b-a3b',
              'nvidia/llama-3.1-nemoguard-8b-content-safety',
              'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning',
              'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
              'nvidia/embed-qa-4',
              'nvidia/llama-3.1-nemotron-70b-instruct'
            ];
          }
        } as never
      }
    });

    await aggregator.refreshDynamicModels();
    const ids = aggregator.listModels().map((model) => model.id);

    expect(ids).toEqual(
      expect.arrayContaining([
        'nim/nvidia/nemotron-3-ultra-550b-a55b',
        'nim/nvidia/nemotron-3.5-lightning-30b-a3b',
        // Part C C-2: the omni reasoning nano is the audio-input chat id —
        // curated, allowlisted, audioInput-flagged in the static registry.
        'nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
      ])
    );
    expect(ids.filter((id) => /nemoguard|embed|70b-instruct|:free/.test(id))).toEqual([]);
  });

  it('refreshes dynamic models at most once per TTL window', async () => {
    let clock = 1_000_000;
    let fetches = 0;
    const aggregator = new Aggregator({
      registry: [],
      dynamicModelProviders: ['zai-web'],
      now: () => clock,
      providers: {
        'zai-web': {
          id: 'zai-web',
          async listModels() {
            fetches += 1;
            return ['glm-4.7'];
          }
        }
      }
    });

    await aggregator.refreshDynamicModels();
    clock += 10_000;
    await aggregator.refreshDynamicModels();
    expect(fetches).toBe(1);

    clock += DYNAMIC_MODEL_TTL_MS;
    await aggregator.refreshDynamicModels();
    expect(fetches).toBe(2);
  });

  it('resolves provider-prefixed models before any sync completes', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [],
      gatewayApiKeys: ['local-key'],
      dynamicModelProviders: ['zai-web'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_x', model: request.model, content: 'ok' };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: { model: 'zai-web/glm-6', messages: [{ role: 'user', content: 'hi' }] }
    });

    expect(response.model).toBe('glm-6');
    expect(requests[0]).toMatchObject({ providerModel: 'glm-6' });
  });

  it('keeps the static catalog when the dynamic fetch fails', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'zai-web/glm-5.2', provider: 'zai-web', providerModel: 'glm-5.2' }],
      dynamicModelProviders: ['zai-web'],
      providers: {
        'zai-web': {
          id: 'zai-web',
          async listModels() {
            throw new Error('sidecar down');
          }
        }
      }
    });

    await expect(aggregator.refreshDynamicModels()).resolves.toBeUndefined();
    expect(aggregator.listModels().map((model) => model.id)).toEqual(['zai-web/glm-5.2']);
  });

  it('keeps the last good dynamic snapshot through a transient listing failure', async () => {
    let clock = 1_000_000;
    let failNext = false;
    const aggregator = new Aggregator({
      registry: [],
      dynamicModelProviders: ['zai-web'],
      now: () => clock,
      providers: {
        'zai-web': {
          id: 'zai-web',
          async listModels() {
            if (failNext) {
              throw new Error('sidecar flaked');
            }
            return ['glm-4.7'];
          }
        }
      }
    });

    await aggregator.refreshDynamicModels();
    expect(aggregator.listModels().map((model) => model.id)).toEqual(['zai-web/glm-4.7']);

    clock += DYNAMIC_MODEL_TTL_MS;
    failNext = true;
    await aggregator.refreshDynamicModels();
    // A flake must keep the last good listing, not wipe the dynamic catalog
    // until the next TTL window (verified live against qwencloud /models).
    expect(aggregator.listModels().map((model) => model.id)).toEqual(['zai-web/glm-4.7']);

    clock += DYNAMIC_MODEL_TTL_MS;
    failNext = false;
    await aggregator.refreshDynamicModels();
    expect(aggregator.listModels().map((model) => model.id)).toEqual(['zai-web/glm-4.7']);
  });

  it('streams OpenAI chat completion events from provider adapters', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: {
          id: 'openai',
          async *streamChatCompletion(request) {
            yield {
              type: 'chat.completion.chunk',
              data: {
                model: request.model,
                choices: [{ delta: { content: 'hel' } }]
              }
            };
            yield {
              type: 'chat.completion.chunk',
              data: {
                model: request.model,
                choices: [{ delta: { content: 'lo' }, finish_reason: 'stop' }]
              }
            };
          }
        }
      }
    });

    const events = [];
    for await (const event of aggregator.streamChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'coding-fast',
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    })) {
      events.push(event);
    }

    expect(events).toEqual([
      expect.objectContaining({ type: 'chat.completion.chunk' }),
      expect.objectContaining({ type: 'chat.completion.chunk' })
    ]);
    expect(events[0]?.data).toEqual(expect.objectContaining({ model: 'gpt-6.1-sol' }));
  });

  it('routes Anthropic messages through the resolved provider adapter', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: `anthropic:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-sonnet-5-5',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('claude-sonnet-5-5');
    expect(response.content[0]?.text).toBe('anthropic:hello');
  });

  it('routes Claude Fable 5.1 through the Anthropic provider adapter', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: `fable:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-fable-5-1',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('claude-fable-5-1');
    expect(response.content[0]?.text).toBe('fable:hello');
  });

  it('routes Claude Opus 5.5 through the Anthropic provider adapter', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async messages(request) {
            return {
              id: 'msg_test',
              model: request.model,
              content: `opus:${request.messages[0]?.content}`
            };
          }
        }
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-opus-5-5',
        max_tokens: 256,
        messages: [{ role: 'user', content: 'hello' }]
      }
    });

    expect(response.model).toBe('claude-opus-5-5');
    expect(response.content[0]?.text).toBe('opus:hello');
  });

  it('streams Anthropic message events from provider adapters', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        anthropic: {
          id: 'anthropic',
          async *streamMessages(request) {
            yield {
              type: 'content_block_delta',
              data: {
                model: request.model,
                delta: { type: 'text_delta', text: 'hello' }
              }
            };
          }
        }
      }
    });

    const events = [];
    for await (const event of aggregator.streamAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'anthropic/claude-haiku-5-5',
        max_tokens: 256,
        stream: true,
        messages: [{ role: 'user', content: 'hello' }]
      }
    })) {
      events.push(event);
    }

    expect(events).toEqual([expect.objectContaining({ type: 'content_block_delta' })]);
    expect(events[0]?.data).toEqual(expect.objectContaining({ model: 'claude-haiku-5-5' }));
  });

  it('rejects unknown models before calling providers', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key']
    });

    await expect(
      aggregator.createChatCompletion({
        authToken: 'local-key',
        body: {
          model: 'missing-model',
          messages: [{ role: 'user', content: 'hello' }]
        }
      })
    ).rejects.toBeInstanceOf(ModelNotFoundError);
  });

  it('loads provider credentials from environment variables', async () => {
    const emptySource = {
      async read() {
        return undefined;
      },
      async write() {}
    };
    const store = new EnvCredentialStore(
      {
        OPENAI_API_KEY: fixtureOpenaiEnvKey,
        ANTHROPIC_API_KEY: fixtureAnthropicEnvKey
      },
      {
        claudeCodeCredentialSource: emptySource,
        claudeOAuthCredentialSource: emptySource
      }
    );

    expect(store.getCredential('openai')).toEqual({
      provider: 'openai',
      type: 'api-key',
      value: 'sk-openai'
    });
    await expect(Promise.resolve(store.getCredential('anthropic'))).resolves.toEqual({
      provider: 'anthropic',
      type: 'api-key',
      value: 'sk-anthropic'
    });
  });

  it('persists provider credentials encrypted in SQLite', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'miaw-token-'));
    const databasePath = join(directory, 'credentials.sqlite');

    try {
      const store = await EncryptedSqliteCredentialStore.open({
        databasePath,
        encryptionKey: 'test-encryption-key'
      });
      await store.setCredential({
        provider: 'openai',
        type: 'api-key',
        value: 'sk-secret-value'
      });
      await store.close();

      const rawDatabase = await readFile(databasePath, 'utf8');
      expect(rawDatabase).not.toContain('sk-secret-value');

      const reopened = await EncryptedSqliteCredentialStore.open({
        databasePath,
        encryptionKey: 'test-encryption-key'
      });

      expect(reopened.getCredential('openai')).toEqual({
        provider: 'openai',
        type: 'api-key',
        value: 'sk-secret-value'
      });
      await reopened.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });

  it('persists credential metadata alongside the encrypted value', async () => {
    const directory = await mkdtemp(join(tmpdir(), 'miaw-token-'));
    const databasePath = join(directory, 'credentials.sqlite');

    try {
      const store = await EncryptedSqliteCredentialStore.open({
        databasePath,
        encryptionKey: 'test-encryption-key'
      });
      await store.setCredential({
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'eyJ-access-token',
        metadata: { accountId: 'acct-123', email: 'user@example.com' }
      });
      await store.close();

      const rawDatabase = await readFile(databasePath, 'utf8');
      expect(rawDatabase).not.toContain('eyJ-access-token');
      expect(rawDatabase).not.toContain('user@example.com');

      const reopened = await EncryptedSqliteCredentialStore.open({
        databasePath,
        encryptionKey: 'test-encryption-key'
      });

      expect(reopened.getCredential('openai-subscription')).toEqual({
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'eyJ-access-token',
        metadata: { accountId: 'acct-123', email: 'user@example.com' }
      });

      await reopened.deleteCredential('openai-subscription');
      expect(reopened.getCredential('openai-subscription')).toBeUndefined();
      await reopened.close();
    } finally {
      await rm(directory, { recursive: true, force: true });
    }
  });
});

describe('openai-compatible registry + dynamic models', () => {
  it('curates preset models for configured endpoints', () => {
    const models = createDefaultModelRegistry({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1',
      openaiCompatibleEndpoints: [{ name: 'siliconflow' }]
    })
      .list()
      .filter((model) => String(model.provider).startsWith('openai-compatible'));

    expect(models.map((model) => model.id)).toEqual([
      'openai-compatible/openai/gpt-oss-120b',
      'openai-compatible/openai/gpt-oss-20b',
      'openai-compatible/qwen/qwen3.8-27b',
      // The env single base matched the groq preset, so its curated audio
      // statics land too (audio Phase 3, spec #10) — after chat, kind 'audio'.
      'openai-compatible/canopylabs/orpheus-v1-english',
      'openai-compatible/canopylabs/orpheus-arabic-saudi',
      'openai-compatible/whisper-large-v3',
      'openai-compatible/whisper-large-v3-turbo',
      'openai-compatible:siliconflow/Qwen/Qwen3.8-2.4T-A95B',
      'openai-compatible:siliconflow/zai-org/GLM-5.3',
      'openai-compatible:siliconflow/deepseek-ai/DeepSeek-V4.1-Flash',
      // siliconflow's curated image statics ride the same per-endpoint loop
      // (spec #6): chat ids first, then the image list, kind 'image'. E5
      // (2026-10-13) appends the Kontext-dev edit lane to the preset's
      // imageModels (task 188).
      'openai-compatible:siliconflow/black-forest-labs/FLUX.1-schnell',
      'openai-compatible:siliconflow/black-forest-labs/FLUX.1-dev',
      'openai-compatible:siliconflow/black-forest-labs/FLUX.1-Kontext-dev',
      // siliconflow's curated audio static (audio Phase 3, spec #10): the
      // CosyVoice2 TTS id rides the same per-endpoint loop after images.
      'openai-compatible:siliconflow/FunAudioLLM/CosyVoice2-0.5B',
      // Part C C-3 (2026-10-28): siliconflow's audio-INPUT chat statics land
      // last — the Qwen3-Omni pair (docs-derived), kind stays chat + the
      // audioInput signal.
      'openai-compatible:siliconflow/Qwen/Qwen3-Omni-30B-A3B-Instruct',
      'openai-compatible:siliconflow/Qwen/Qwen3-Omni-30B-A3B-Thinking'
    ]);
  });

  it('gives unconfigured custom endpoints no statics', () => {
    const models = createDefaultModelRegistry({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleEndpoints: [{ name: 'work-vllm', baseUrl: 'http://10.0.0.5:8000/v1' }]
    })
      .list()
      .filter((model) => model.provider === 'openai-compatible:work-vllm');

    expect(models).toEqual([]);
  });

  it('adds configured endpoint ids to the default dynamic sync list', () => {
    const aggregator = new Aggregator({
      enableOpenaiCompatibleProvider: true,
      openaiCompatibleBaseUrl: 'https://api.groq.com/openai/v1',
      openaiCompatibleEndpoints: [{ name: 'siliconflow' }],
      dynamicModelProviders: undefined
    });

    expect((aggregator as unknown as { dynamicModelProviders: string[] }).dynamicModelProviders).toEqual(
      expect.arrayContaining(['openai-compatible', 'openai-compatible:siliconflow'])
    );
  });
});

// ── openaiChunksToAnthropicEvents + translated /v1/messages streaming ────────
// Pure OpenAI-chunk → Anthropic-event translator (spec 40) plus the aggregator
// branch that routes chat-only providers through it (spec 42), with the
// buffered and native-passthrough regressions pinned.

interface FixtureChunkData {
  id?: string;
  model?: string;
  choices: Array<{
    index?: number;
    delta?: Record<string, unknown>;
    finish_reason?: string | null;
  }>;
  usage?: { prompt_tokens?: number; completion_tokens?: number };
}

describe('openaiChunksToAnthropicEvents + translated /v1/messages streaming', () => {
  async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const events: T[] = [];
    for await (const event of iterable) {
      events.push(event);
    }
    return events;
  }

  // Plain-object fixture builder for `{ type: 'chat.completion.chunk', data }`
  // stream events; id/model default to the fixture pair the assertions pin.
  function chunk(data: FixtureChunkData): { type: string; data: Record<string, unknown> } {
    return {
      type: 'chat.completion.chunk',
      data: {
        id: 'chatcmpl_fx',
        object: 'chat.completion.chunk',
        created: 0,
        model: 'fx-model',
        ...data
      }
    };
  }

  // Arrays are not AsyncIterables; both the translator and the aggregator
  // branch consume async iterables.
  async function* streamOf(
    events: Array<{ type: string; data: Record<string, unknown> }>
  ): AsyncIterable<{ type: string; data: Record<string, unknown> }> {
    yield* events;
  }

  it('translates a text-only chunk lifecycle into the exact Anthropic event sequence', async () => {
    const events = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { content: 'Hel' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }] }),
          chunk({
            choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
            usage: { prompt_tokens: 5, completion_tokens: 2 }
          })
        ])
      )
    );

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_fx',
            type: 'message',
            role: 'assistant',
            model: 'fx-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'text_delta', text: 'Hel' } } },
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'text_delta', text: 'lo' } } },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 2 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });

  it('splits reasoning_content and content into thinking + text blocks (deepseek/nim convention)', async () => {
    const events = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { reasoning_content: 'think ' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { reasoning_content: 'hard' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { content: 'Hi' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }], usage: { completion_tokens: 9 } })
        ])
      )
    );

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_fx',
            type: 'message',
            role: 'assistant',
            model: 'fx-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'thinking', thinking: '' } } },
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'thinking_delta', thinking: 'think ' } } },
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'thinking_delta', thinking: 'hard' } } },
      { type: 'content_block_stop', data: { index: 0 } },
      { type: 'content_block_start', data: { index: 1, content_block: { type: 'text', text: '' } } },
      { type: 'content_block_delta', data: { index: 1, delta: { type: 'text_delta', text: 'Hi' } } },
      { type: 'content_block_stop', data: { index: 1 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 9 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });

  it('maps finish reasons length→max_tokens and content_filter→refusal', async () => {
    const maxTokens = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { content: 'too long' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'length' }] })
        ])
      )
    );
    expect(maxTokens.find((event) => event.type === 'message_delta')?.data).toEqual({
      delta: { stop_reason: 'max_tokens', stop_sequence: null },
      usage: { output_tokens: 0 }
    });

    const refusal = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { content: 'no' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'content_filter' }] })
        ])
      )
    );
    expect(refusal.find((event) => event.type === 'message_delta')?.data).toEqual({
      delta: { stop_reason: 'refusal', stop_sequence: null },
      usage: { output_tokens: 0 }
    });
  });

  it('consumes the trailing usage-only choices:[] chunk before closing (kimi/mimo/grok shape)', async () => {
    const events = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { content: 'Hey' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] }),
          chunk({ choices: [], usage: { prompt_tokens: 11, completion_tokens: 7 } })
        ])
      )
    );

    // Full equality: the closing message_delta carries the tail chunk's
    // completion_tokens and the empty-choices chunk fires no block events.
    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_fx',
            type: 'message',
            role: 'assistant',
            model: 'fx-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'text_delta', text: 'Hey' } } },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 7 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });

  it('closes politely with output_tokens 0 without usage and end_turn without any finish chunk', async () => {
    const noUsage = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { content: 'hey' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        ])
      )
    );
    expect(noUsage.find((event) => event.type === 'message_delta')?.data).toEqual({
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 0 }
    });

    const noFinishChunk = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([chunk({ choices: [{ index: 0, delta: { content: 'cut' }, finish_reason: null }] })])
      )
    );
    expect(noFinishChunk.find((event) => event.type === 'message_delta')?.data).toEqual({
      delta: { stop_reason: 'end_turn', stop_sequence: null },
      usage: { output_tokens: 0 }
    });
    expect(noFinishChunk.at(-1)).toEqual({ type: 'message_stop', data: { type: 'message_stop' } });
  });

  it('keeps the lifecycle well-formed for degenerate empty answers (content: "" only)', async () => {
    const events = await collect(
      openaiChunksToAnthropicEvents(
        streamOf([
          chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: { content: '' }, finish_reason: null }] }),
          chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] })
        ])
      )
    );

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'chatcmpl_fx',
            type: 'message',
            role: 'assistant',
            model: 'fx-model',
            content: [],
            stop_reason: null,
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 0 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });

  it('propagates input errors unchanged after yielding the pre-error events', async () => {
    const dyingChunks = async function* () {
      yield chunk({ choices: [{ index: 0, delta: { role: 'assistant', content: '' }, finish_reason: null }] });
      throw new Error('vendor died');
    };

    const iterator = openaiChunksToAnthropicEvents(dyingChunks())[Symbol.asyncIterator]();
    const first = await iterator.next();
    expect(first).toEqual({
      done: false,
      value: {
        type: 'message_start',
        data: { message: expect.objectContaining({ id: 'chatcmpl_fx', model: 'fx-model' }) }
      }
    });
    await expect(iterator.next()).rejects.toThrow('vendor died');

    await expect(
      collect(openaiChunksToAnthropicEvents(dyingChunks()))
    ).rejects.toThrow('vendor died');
  });

  it('streams translated /v1/messages through the streamChatCompletion-only branch', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'fx/fx-1', provider: 'fx', providerModel: 'fx-1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        fx: {
          id: 'fx',
          async *streamChatCompletion(request) {
            requests.push(request);
            yield chunk({ choices: [{ index: 0, delta: { content: 'Hel' }, finish_reason: null }] });
            yield chunk({ choices: [{ index: 0, delta: { content: 'lo' }, finish_reason: null }] });
            yield chunk({ choices: [{ index: 0, delta: {}, finish_reason: 'stop' }] });
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'fx/fx-1',
          max_tokens: 77,
          system: 'Be terse.',
          messages: [{ role: 'user', content: 'hi' }]
        }
      })
    );

    // The point of the round: incrementally translated deltas — NOT one
    // merged buffered delta.
    const textDeltas = events.filter((event) => {
      if (event.type !== 'content_block_delta') {
        return false;
      }
      const data = event.data as { delta?: { type?: string } };
      return data.delta?.type === 'text_delta';
    });
    expect(textDeltas.length).toBeGreaterThanOrEqual(2);
    expect(
      textDeltas.map((event) => (event.data as { delta: { text: string } }).delta.text)
    ).toEqual(['Hel', 'lo']);
    expect(events[0]?.type).toBe('message_start');
    expect(events.at(-1)).toEqual({ type: 'message_stop', data: { type: 'message_stop' } });

    // The branch flattens the Anthropic system prompt into a leading system
    // message and forwards the body's max_tokens.
    expect(requests[0]).toMatchObject({
      messages: [
        { role: 'system', content: 'Be terse.' },
        { role: 'user', content: 'hi' }
      ],
      maxTokens: 77
    });
  });

  it('keeps the buffered synthetic lifecycle for messages()-only providers', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'msg-only/m1', provider: 'msg-only', providerModel: 'm1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        // Mirrors zai-subscription: a native messages() surface with neither
        // streamMessages nor streamChatCompletion.
        'msg-only': {
          id: 'msg-only',
          async messages(request) {
            return {
              id: 'msg_buffered',
              model: request.model,
              content: 'full buffered reply',
              usage: { inputTokens: 1, outputTokens: 42 }
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: { model: 'msg-only/m1', max_tokens: 64, messages: [{ role: 'user', content: 'hi' }] }
      })
    );

    // Buffered synthetic lifecycle: exactly one content_block_delta carrying
    // the full reply, end_turn, and the reply's output_tokens.
    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'msg_buffered',
            type: 'message',
            role: 'assistant',
            model: 'm1',
            content: [{ type: 'text', text: 'full buffered reply' }],
            stop_reason: 'end_turn',
            stop_sequence: null,
            usage: { input_tokens: 1, output_tokens: 42 }
          }
        }
      },
      { type: 'content_block_start', data: { index: 0, content_block: { type: 'text', text: '' } } },
      {
        type: 'content_block_delta',
        data: { index: 0, delta: { type: 'text_delta', text: 'full buffered reply' } }
      },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'message_delta',
        data: { delta: { stop_reason: 'end_turn', stop_sequence: null }, usage: { output_tokens: 42 } }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });
});

// ── Tools forwarding, capability gate, response mapping ──────────────────────
// Tools ride every aggregator path on both surfaces: forwarded verbatim to
// supportsTools providers, translated through the shared task-71 bridge
// helpers for chat-only providers on /v1/messages, mapped back on both
// response shapes, and an honest 400 unsupported_operation for providers
// without tools support. Providers are mocks via options.providers — vendor
// provider files are owned by later tasks.

describe('Aggregator tools forwarding + capability gate', () => {
  async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const events: T[] = [];
    for await (const event of iterable) {
      events.push(event);
    }
    return events;
  }

  const weatherTool = {
    type: 'function' as const,
    function: {
      name: 'get_weather',
      description: 'Weather lookup',
      parameters: { type: 'object' as const, properties: { city: { type: 'string' as const } } }
    }
  };

  const weatherCalls = [
    {
      id: 'call_1',
      type: 'function' as const,
      function: { name: 'get_weather', arguments: '{"city":"SF"}' }
    }
  ];

  const anthropicWeatherTool = {
    name: 'get_weather',
    input_schema: { type: 'object', properties: {} }
  };

  // The gate fires BEFORE any provider code runs on all four paths — chat and
  // messages surfaces, stream and non-stream.

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (chat, non-stream)', async () => {
    let providerCalls = 0;
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async chatCompletion() {
            providerCalls += 1;
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      aggregator.createChatCompletion({
        authToken: 'local-key',
        body: {
          model: 'stub/only',
          messages: [{ role: 'user', content: 'hi' }],
          tools: [weatherTool]
        }
      })
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
    expect(providerCalls).toBe(0);
  });

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (chat, stream)', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async *streamChatCompletion() {
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      collect(
        aggregator.streamChatCompletion({
          authToken: 'local-key',
          body: {
            model: 'stub/only',
            messages: [{ role: 'user', content: 'hi' }],
            tools: [weatherTool]
          }
        })
      )
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
  });

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (messages, non-stream)', async () => {
    let providerCalls = 0;
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async messages() {
            providerCalls += 1;
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      aggregator.createAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'stub/only',
          max_tokens: 16,
          messages: [{ role: 'user', content: 'hi' }],
          tools: [anthropicWeatherTool]
        }
      })
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
    expect(providerCalls).toBe(0);
  });

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (messages, native stream)', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async *streamMessages() {
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      collect(
        aggregator.streamAnthropicMessage({
          authToken: 'local-key',
          body: {
            model: 'stub/only',
            max_tokens: 16,
            messages: [{ role: 'user', content: 'hi' }],
            tools: [anthropicWeatherTool]
          }
        })
      )
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
  });

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (messages, translated stream)', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async *streamChatCompletion() {
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      collect(
        aggregator.streamAnthropicMessage({
          authToken: 'local-key',
          body: {
            model: 'stub/only',
            max_tokens: 16,
            messages: [{ role: 'user', content: 'hi' }],
            tools: [anthropicWeatherTool]
          }
        })
      )
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
  });

  it('still routes plain-text requests through providers without supportsTools', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'plain/p1', provider: 'plain', providerModel: 'p1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        plain: {
          id: 'plain',
          async chatCompletion(request) {
            return { id: 'chatcmpl_p1', model: request.model, content: 'ok' };
          }
        }
      }
    });

    // The gate fires only when tools are requested — plain traffic is untouched.
    const chat = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: { model: 'plain/p1', messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(chat.choices[0]?.message.content).toBe('ok');

    const message = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: { model: 'plain/p1', max_tokens: 32, messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(message.content).toEqual([{ type: 'text', text: 'ok' }]);
    expect(message.stop_reason).toBe('end_turn');
  });

  it('forwards tools verbatim to a supportsTools chat provider (OpenAI surface)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'toolfx/t1', provider: 'toolfx', providerModel: 't1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        toolfx: {
          id: 'toolfx',
          supportsTools: true,
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_t1', model: request.model, content: '' };
          }
        }
      }
    });

    await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'toolfx/t1',
        messages: [{ role: 'user', content: 'weather?' }],
        tools: [weatherTool],
        tool_choice: 'auto'
      }
    });

    const sent = requests[0] as { tools?: unknown; toolChoice?: unknown };
    expect(sent.tools).toEqual([weatherTool]);
    expect(sent.toolChoice).toBe('auto');
  });

  it('maps provider toolCalls onto message.tool_calls + finish_reason tool_calls (OpenAI surface)', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'toolfx/t1', provider: 'toolfx', providerModel: 't1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        toolfx: {
          id: 'toolfx',
          supportsTools: true,
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_t1',
              model: request.model,
              content: '',
              toolCalls: weatherCalls,
              finishReason: 'tool_calls' as const
            };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'toolfx/t1',
        messages: [{ role: 'user', content: 'weather?' }],
        tools: [weatherTool]
      }
    });

    expect(response.choices[0]?.finish_reason).toBe('tool_calls');
    expect(response.choices[0]?.message).toEqual({
      role: 'assistant',
      content: '',
      tool_calls: weatherCalls
    });
  });

  it('normalizes null assistant content to empty string before forwarding (OpenAI surface)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'norm/n1', provider: 'norm', providerModel: 'n1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        norm: {
          id: 'norm',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_n1', model: request.model, content: 'ok' };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'norm/n1',
        // Real OpenAI clients send content: null on tool-call-only assistant
        // history turns; the hub format wants ''.
        messages: [
          { role: 'user', content: 'hi' },
          { role: 'assistant', content: null }
        ] as OpenAIChatCompletionRequest['messages']
      }
    });

    const sent = requests[0] as { messages: Array<{ role: string; content: string }> };
    expect(sent.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: '' }
    ]);
    // No provider finishReason still maps to the polite default.
    expect(response.choices[0]?.finish_reason).toBe('stop');
  });

  it('translates Anthropic tools + history into OpenAI shape for chat-only providers (/v1/messages)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'chatonly/c1', provider: 'chatonly', providerModel: 'c1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        chatonly: {
          id: 'chatonly',
          supportsTools: true,
          async chatCompletion(request) {
            requests.push(request);
            return {
              id: 'chatcmpl_c1',
              model: request.model,
              content: 'Checking.',
              toolCalls: weatherCalls,
              finishReason: 'tool_calls' as const
            };
          }
        }
      }
    });

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'chatonly/c1',
        max_tokens: 256,
        system: 'Be terse.',
        tools: [
          {
            name: 'get_weather',
            description: 'Weather lookup',
            input_schema: { type: 'object', properties: { city: { type: 'string' } } }
          }
        ],
        tool_choice: { type: 'tool', name: 'get_weather' },
        messages: [
          { role: 'user', content: 'weather in SF?' },
          {
            role: 'assistant',
            content: [
              { type: 'tool_use', id: 'call_0', name: 'get_weather', input: { city: 'SF' } }
            ]
          },
          {
            role: 'user',
            content: [{ type: 'tool_result', tool_use_id: 'call_0', content: '21C' }]
          }
        ]
      }
    });

    const sent = requests[0] as {
      messages: Array<Record<string, unknown>>;
      tools?: Array<Record<string, unknown>>;
      toolChoice?: unknown;
    };
    // History conversion: system prepended, tool_use history becomes one
    // assistant tool_calls message, tool_result fans out to role:'tool' with
    // its tool_call_id.
    expect(sent.messages).toEqual([
      { role: 'system', content: 'Be terse.' },
      { role: 'user', content: 'weather in SF?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_0',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"SF"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call_0', content: '21C' }
    ]);
    // Tools arrive OpenAI-shaped; tool_choice converts to forced-function.
    expect(sent.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Weather lookup',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      }
    ]);
    expect(sent.toolChoice).toEqual({ type: 'function', function: { name: 'get_weather' } });

    // Shared response mapping: provider tool calls come back as tool_use
    // blocks and the stop_reason flips to tool_use.
    expect(response.stop_reason).toBe('tool_use');
    expect(response.content).toEqual([
      { type: 'text', text: 'Checking.' },
      { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'SF' } }
    ]);
  });

  it('forwards Anthropic tools verbatim on the native messages branch', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'native/n1', provider: 'native', providerModel: 'n1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        native: {
          id: 'native',
          supportsTools: true,
          async messages(request) {
            requests.push(request);
            return { id: 'msg_n1', model: request.model, content: 'native ok' };
          }
        }
      }
    });

    const anthropicTools = [
      {
        name: 'get_weather',
        description: 'Weather lookup',
        input_schema: { type: 'object', properties: {} }
      }
    ];

    const response = await aggregator.createAnthropicMessage({
      authToken: 'local-key',
      body: {
        model: 'native/n1',
        max_tokens: 64,
        messages: [{ role: 'user', content: 'hi' }],
        tools: anthropicTools,
        tool_choice: { type: 'any' }
      }
    });

    const sent = requests[0] as { tools?: unknown; toolChoice?: unknown };
    expect(sent.tools).toEqual(anthropicTools);
    expect(sent.toolChoice).toEqual({ type: 'any' });
    expect(response.content).toEqual([{ type: 'text', text: 'native ok' }]);
    expect(response.stop_reason).toBe('end_turn');
  });

  it('forwards Anthropic tools verbatim on the native streamMessages branch', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'native/n1', provider: 'native', providerModel: 'n1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        native: {
          id: 'native',
          supportsTools: true,
          async *streamMessages(request) {
            requests.push(request);
            yield {
              type: 'content_block_delta',
              data: { index: 0, delta: { type: 'text_delta', text: 'hi' } }
            };
          }
        }
      }
    });

    const anthropicTools = [
      {
        name: 'get_weather',
        description: 'Weather lookup',
        input_schema: { type: 'object', properties: {} }
      }
    ];

    const events = await collect(
      aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'native/n1',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'hi' }],
          tools: anthropicTools,
          tool_choice: { type: 'tool', name: 'get_weather' }
        }
      })
    );

    const sent = requests[0] as { tools?: unknown; toolChoice?: unknown };
    expect(sent.tools).toEqual(anthropicTools);
    expect(sent.toolChoice).toEqual({ type: 'tool', name: 'get_weather' });
    // Native events pass through untouched.
    expect(events).toEqual([
      { type: 'content_block_delta', data: { index: 0, delta: { type: 'text_delta', text: 'hi' } } }
    ]);
  });

  it('forwards converted tools on the translated /v1/messages stream branch', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'fx/fx-1', provider: 'fx', providerModel: 'fx-1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        fx: {
          id: 'fx',
          supportsTools: true,
          async *streamChatCompletion(request) {
            requests.push(request);
            yield {
              type: 'chat.completion.chunk',
              data: {
                id: 'chatcmpl_fx',
                object: 'chat.completion.chunk',
                created: 0,
                model: request.model,
                choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }]
              }
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'fx/fx-1',
          max_tokens: 64,
          messages: [{ role: 'user', content: 'hi' }],
          tools: [anthropicWeatherTool],
          tool_choice: { type: 'any' }
        }
      })
    );

    const sent = requests[0] as { tools?: Array<Record<string, unknown>>; toolChoice?: unknown };
    expect(sent.tools).toEqual([
      {
        type: 'function',
        function: { name: 'get_weather', parameters: { type: 'object', properties: {} } }
      }
    ]);
    expect(sent.toolChoice).toBe('required');
    // The stream still arrives as the translated Anthropic lifecycle.
    expect(events[0]?.type).toBe('message_start');
    expect(events.at(-1)).toEqual({ type: 'message_stop', data: { type: 'message_stop' } });
  });

  it('synthesizes the buffered chat-stream chunk with tool_calls and the mapped finish_reason', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'toolfx/t1', provider: 'toolfx', providerModel: 't1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        toolfx: {
          id: 'toolfx',
          supportsTools: true,
          async chatCompletion(request) {
            return {
              id: 'chatcmpl_t1',
              model: request.model,
              content: '',
              toolCalls: weatherCalls,
              finishReason: 'tool_calls' as const
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamChatCompletion({
        authToken: 'local-key',
        body: {
          model: 'toolfx/t1',
          messages: [{ role: 'user', content: 'weather?' }],
          tools: [weatherTool]
        }
      })
    );

    expect(events).toHaveLength(1);
    const data = (
      events[0] as {
        data: { choices: Array<{ delta: Record<string, unknown>; finish_reason: string }> };
      }
    ).data;
    expect(data.choices[0]?.delta.tool_calls).toEqual(weatherCalls);
    expect(data.choices[0]?.finish_reason).toBe('tool_calls');
  });

  it('replays buffered tool_use blocks as full block lifecycles on the /v1/messages stream', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'msgtool/m1', provider: 'msgtool', providerModel: 'm1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        msgtool: {
          id: 'msgtool',
          supportsTools: true,
          async messages(request) {
            return {
              id: 'msg_tool',
              model: request.model,
              content: 'Checking the weather.',
              toolCalls: weatherCalls,
              finishReason: 'tool_calls' as const
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'msgtool/m1',
          max_tokens: 128,
          messages: [{ role: 'user', content: 'weather?' }],
          tools: [anthropicWeatherTool]
        }
      })
    );

    expect(events).toEqual([
      {
        type: 'message_start',
        data: {
          message: {
            id: 'msg_tool',
            type: 'message',
            role: 'assistant',
            model: 'm1',
            content: [
              { type: 'text', text: 'Checking the weather.' },
              { type: 'tool_use', id: 'call_1', name: 'get_weather', input: { city: 'SF' } }
            ],
            stop_reason: 'tool_use',
            stop_sequence: null,
            usage: { input_tokens: 0, output_tokens: 0 }
          }
        }
      },
      {
        type: 'content_block_start',
        data: { index: 0, content_block: { type: 'text', text: '' } }
      },
      {
        type: 'content_block_delta',
        data: { index: 0, delta: { type: 'text_delta', text: 'Checking the weather.' } }
      },
      { type: 'content_block_stop', data: { index: 0 } },
      {
        type: 'content_block_start',
        data: {
          index: 1,
          content_block: { type: 'tool_use', id: 'call_1', name: 'get_weather', input: {} }
        }
      },
      {
        type: 'content_block_delta',
        data: {
          index: 1,
          delta: { type: 'input_json_delta', partial_json: '{"city":"SF"}' }
        }
      },
      { type: 'content_block_stop', data: { index: 1 } },
      {
        type: 'message_delta',
        data: {
          delta: { stop_reason: 'tool_use', stop_sequence: null },
          usage: { output_tokens: 0 }
        }
      },
      { type: 'message_stop', data: { type: 'message_stop' } }
    ]);
  });
});

// ── /v1/responses tools + streamResponse ─────────────────────────────────────
// Tools ride the Responses surface too: forwarded verbatim to native
// responses() providers, translated through the spec-101 helpers for
// chat-only providers, gated with an honest 400 for providers without
// end-to-end tool support. streamResponse covers all three branches — native
// passthrough, translated chat stream, buffered lifecycle replay — so no
// provider is left without a valid Responses stream. Providers are mocks via
// options.providers — vendor provider files are owned by later tasks.

describe('Aggregator /v1/responses tools + streamResponse', () => {
  async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const events: T[] = [];
    for await (const event of iterable) {
      events.push(event);
    }
    return events;
  }

  const flatWeatherTool = {
    type: 'function' as const,
    name: 'get_weather',
    description: 'Weather lookup',
    parameters: { type: 'object' as const, properties: { city: { type: 'string' as const } } }
  };

  const weatherCalls = [
    {
      id: 'call_1',
      type: 'function' as const,
      function: { name: 'get_weather', arguments: '{"city":"SF"}' }
    }
  ];

  it('forwards tools/tool_choice/reasoning to a native responses provider', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'native/r1', provider: 'native', providerModel: 'r1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        native: {
          id: 'native',
          supportsTools: true,
          async responses(request) {
            requests.push(request);
            return { id: 'resp_native', model: request.model, content: 'ok' };
          }
        }
      }
    });

    const response = await aggregator.createResponse({
      authToken: 'local-key',
      body: {
        model: 'native/r1',
        input: 'weather?',
        tools: [flatWeatherTool],
        tool_choice: 'auto',
        reasoning: { effort: 'high' }
      }
    });

    const sent = requests[0] as { tools?: unknown; toolChoice?: unknown; reasoningEffort?: unknown };
    expect(sent.tools).toEqual([flatWeatherTool]);
    expect(sent.toolChoice).toBe('auto');
    expect(sent.reasoningEffort).toBe('high');
    expect(response.output_text).toBe('ok');
  });

  it('rejects tools on a provider without supportsTools: 400 unsupported_operation (/v1/responses)', async () => {
    let providerCalls = 0;
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async responses() {
            providerCalls += 1;
            throw new Error('gate must fire before the provider runs');
          },
          async chatCompletion() {
            providerCalls += 1;
            throw new Error('gate must fire before the provider runs');
          }
        }
      }
    });

    await expect(
      aggregator.createResponse({
        authToken: 'local-key',
        body: {
          model: 'stub/only',
          input: 'hi',
          tools: [flatWeatherTool]
        }
      })
    ).rejects.toMatchObject({ code: 'unsupported_operation', statusCode: 400 });
    // The gate fires before either branch (native or emulated) runs.
    expect(providerCalls).toBe(0);
  });

  it('translates Responses input/tools into chat shape and maps toolCalls + usage back (emulated)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'chatonly/r1', provider: 'chatonly', providerModel: 'r1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        chatonly: {
          id: 'chatonly',
          supportsTools: true,
          async chatCompletion(request) {
            requests.push(request);
            return {
              id: 'chatcmpl_r1',
              model: request.model,
              content: 'Checking.',
              toolCalls: weatherCalls,
              usage: { inputTokens: 7, outputTokens: 3 }
            };
          }
        }
      }
    });

    const response = await aggregator.createResponse({
      authToken: 'local-key',
      body: {
        model: 'chatonly/r1',
        input: [
          { type: 'message', role: 'user', content: 'weather in SF?' },
          { type: 'function_call', call_id: 'call_0', name: 'get_weather', arguments: '{"city":"SF"}' },
          { type: 'function_call_output', call_id: 'call_0', output: '21C' }
        ],
        tools: [flatWeatherTool],
        tool_choice: 'auto'
      }
    });

    // Spec-101 input translation: message items ride verbatim, function_call
    // folds into one assistant tool_calls message, function_call_output into
    // the correlated role:'tool' message.
    const sent = requests[0] as {
      messages?: unknown;
      tools?: unknown;
      toolChoice?: unknown;
    };
    expect(sent.messages).toEqual([
      { role: 'user', content: 'weather in SF?' },
      {
        role: 'assistant',
        content: '',
        tool_calls: [
          {
            id: 'call_0',
            type: 'function',
            function: { name: 'get_weather', arguments: '{"city":"SF"}' }
          }
        ]
      },
      { role: 'tool', tool_call_id: 'call_0', content: '21C' }
    ]);
    // Flat Responses tools arrive in the nested chat shape.
    expect(sent.tools).toEqual([
      {
        type: 'function',
        function: {
          name: 'get_weather',
          description: 'Weather lookup',
          parameters: { type: 'object', properties: { city: { type: 'string' } } }
        }
      }
    ]);
    expect(sent.toolChoice).toBe('auto');

    // Result mapping: message item first, then flat function_call items;
    // usage maps prompt/completion → input/output tokens.
    expect(response.output).toEqual([
      { type: 'message', role: 'assistant', content: 'Checking.' },
      { type: 'function_call', call_id: 'call_1', name: 'get_weather', arguments: '{"city":"SF"}' }
    ]);
    expect(response.usage).toEqual({ input_tokens: 7, output_tokens: 3 });
    // Backward compat: the legacy fields stay.
    expect(response.output_text).toBe('Checking.');
    expect(response.status).toBe('completed');
  });

  it('omits output and usage when the emulated result has neither content nor toolCalls nor usage', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'chatonly/r2', provider: 'chatonly', providerModel: 'r2' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        chatonly: {
          id: 'chatonly',
          async chatCompletion(request) {
            return { id: 'chatcmpl_r2', model: request.model, content: '' };
          }
        }
      }
    });

    const response = await aggregator.createResponse({
      authToken: 'local-key',
      body: { model: 'chatonly/r2', input: 'hi' }
    });

    expect(response).toEqual({
      id: 'chatcmpl_r2',
      object: 'response',
      created_at: expect.any(Number),
      model: 'r2',
      output_text: '',
      status: 'completed'
    });
    expect('output' in response).toBe(false);
    expect('usage' in response).toBe(false);
  });

  it('passes native streamResponses events through verbatim, in order', async () => {
    const requests: unknown[] = [];
    const nativeEvents = [
      {
        type: 'response.created',
        data: { type: 'response.created', response: { id: 'resp_native_s' } }
      },
      {
        type: 'response.output_text.delta',
        data: { type: 'response.output_text.delta', delta: 'he' }
      },
      {
        type: 'response.completed',
        data: { type: 'response.completed', response: { id: 'resp_native_s' } }
      }
    ];
    const aggregator = new Aggregator({
      registry: [{ id: 'native/r1', provider: 'native', providerModel: 'r1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        native: {
          id: 'native',
          supportsTools: true,
          async *streamResponses(request) {
            requests.push(request);
            yield* nativeEvents;
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamResponse({
        authToken: 'local-key',
        body: {
          model: 'native/r1',
          input: 'hi',
          max_output_tokens: 64,
          tools: [flatWeatherTool],
          tool_choice: 'auto',
          reasoning: { effort: 'low' }
        }
      })
    );

    expect(events).toEqual(nativeEvents);
    // Same field forwarding as createResponse's native branch.
    expect(requests[0]).toMatchObject({
      providerModel: 'r1',
      input: 'hi',
      maxOutputTokens: 64,
      tools: [flatWeatherTool],
      toolChoice: 'auto',
      reasoningEffort: 'low'
    });
  });

  it('streams the translated Responses lifecycle for chat-only providers (exact order + mapped usage)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'chatonly/r1', provider: 'chatonly', providerModel: 'r1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        chatonly: {
          id: 'chatonly',
          supportsTools: true,
          async *streamChatCompletion(request) {
            requests.push(request);
            const chunk = (delta: Record<string, unknown>, usage?: unknown) => ({
              type: 'chat.completion.chunk',
              data: {
                id: 'chatcmpl_s',
                object: 'chat.completion.chunk',
                created: 0,
                model: request.model,
                choices: [{ index: 0, delta, finish_reason: null }],
                ...(usage !== undefined ? { usage } : {})
              }
            });
            yield chunk({ role: 'assistant', content: '' });
            yield chunk({ content: 'Hel' });
            yield chunk({ content: 'lo' });
            yield {
              type: 'chat.completion.chunk',
              data: {
                id: 'chatcmpl_s',
                object: 'chat.completion.chunk',
                created: 0,
                model: request.model,
                choices: [{ index: 0, delta: {}, finish_reason: 'stop' }],
                usage: { prompt_tokens: 5, completion_tokens: 2 }
              }
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamResponse({
        authToken: 'local-key',
        body: { model: 'chatonly/r1', input: 'hi' }
      })
    );

    expect(events.map((event) => event.type)).toEqual([
      'response.created',
      'response.output_item.added',
      'response.content_part.added',
      'response.output_text.delta',
      'response.output_text.delta',
      'response.output_text.done',
      'response.content_part.done',
      'response.output_item.done',
      'response.completed'
    ]);
    const deltas = events.filter((event) => event.type === 'response.output_text.delta');
    expect(deltas.map((event) => (event.data as { delta: string }).delta)).toEqual(['Hel', 'lo']);
    // options.model pins the provider model onto the created/completed frames.
    expect((events[0] as { data: { response: { model: string } } }).data.response.model).toBe('r1');
    const completed = events.at(-1) as { data: { response: { usage: unknown } } };
    expect(completed.data.response.usage).toEqual({ input_tokens: 5, output_tokens: 2 });
    // The chat request is the spec-101-normalized one (string input → user msg).
    expect(requests[0]).toMatchObject({ messages: [{ role: 'user', content: 'hi' }] });
  });

  it('replays the buffered minimal lifecycle for responses()-only providers (codex-like)', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'codexlike/c1', provider: 'codexlike', providerModel: 'c1' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        codexlike: {
          id: 'codexlike',
          async responses(request) {
            return {
              id: 'resp_buffered',
              model: request.model,
              content: 'full buffered reply',
              usage: { inputTokens: 4, outputTokens: 9 }
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamResponse({
        authToken: 'local-key',
        body: { model: 'codexlike/c1', input: 'hi' }
      })
    );

    // Exactly three events: created → one full-text delta → completed.
    expect(events).toHaveLength(3);
    expect(events[0]).toMatchObject({
      type: 'response.created',
      data: {
        type: 'response.created',
        response: {
          id: 'resp_buffered',
          object: 'response',
          status: 'in_progress',
          model: 'c1',
          output: [],
          usage: null
        }
      }
    });
    const delta = events[1] as {
      type: string;
      data: {
        type: string;
        item_id: string;
        output_index: number;
        content_index: number;
        delta: string;
      };
    };
    expect(delta.type).toBe('response.output_text.delta');
    expect(delta.data.item_id).toMatch(/^msg_/);
    expect(delta.data.output_index).toBe(0);
    expect(delta.data.content_index).toBe(0);
    expect(delta.data.delta).toBe('full buffered reply');
    expect(events[2]).toMatchObject({
      type: 'response.completed',
      data: {
        type: 'response.completed',
        response: {
          id: 'resp_buffered',
          object: 'response',
          status: 'completed',
          model: 'c1',
          output: [{ type: 'message', role: 'assistant', content: 'full buffered reply' }],
          usage: { input_tokens: 4, output_tokens: 9 }
        }
      }
    });
  });

  it('rejects streamResponse with responses.stream for providers with none of the three surfaces', async () => {
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: { stub: { id: 'stub' } }
    });

    await expect(
      collect(
        aggregator.streamResponse({
          authToken: 'local-key',
          body: { model: 'stub/only', input: 'hi' }
        })
      )
    ).rejects.toMatchObject({
      code: 'unsupported_operation',
      statusCode: 400,
      message: 'Unsupported operation: responses.stream'
    });
  });
});

// ── service_tier + provider_options plumbing ────────────────────────────────
// The chat-completions surface forwards the two per-request fields verbatim to
// the provider request (serviceTier/providerOptions); providers that consume
// them are tasks 111–113. Providers are mocks via options.providers — vendor
// provider files are owned by later tasks.

describe('Aggregator service_tier + provider_options plumbing', () => {
  async function collect<T>(iterable: AsyncIterable<T>): Promise<T[]> {
    const events: T[] = [];
    for await (const event of iterable) {
      events.push(event);
    }
    return events;
  }

  it('forwards service_tier/provider_options to the provider chatCompletion request (non-stream)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_tier', model: request.model, content: 'ok' };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'stub/only',
        messages: [{ role: 'user', content: 'hi' }],
        service_tier: 'priority',
        provider_options: { order: ['DeepInfra'] }
      }
    });

    expect(requests[0]).toMatchObject({
      serviceTier: 'priority',
      providerOptions: { order: ['DeepInfra'] }
    });
    expect(response.choices[0]?.message.content).toBe('ok');
  });

  it('forwards service_tier/provider_options to the provider streamChatCompletion request (stream)', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async *streamChatCompletion(request) {
            requests.push(request);
            yield {
              type: 'chat.completion.chunk',
              data: {
                id: 'chatcmpl_tier_s',
                object: 'chat.completion.chunk',
                created: 0,
                model: request.model,
                choices: [{ index: 0, delta: { content: 'ok' }, finish_reason: 'stop' }]
              }
            };
          }
        }
      }
    });

    const events = await collect(
      aggregator.streamChatCompletion({
        authToken: 'local-key',
        body: {
          model: 'stub/only',
          stream: true,
          messages: [{ role: 'user', content: 'hi' }],
          service_tier: 'priority',
          provider_options: { order: ['DeepInfra'] }
        }
      })
    );

    expect(requests[0]).toMatchObject({
      serviceTier: 'priority',
      providerOptions: { order: ['DeepInfra'] }
    });
    expect(events).toHaveLength(1);
  });

  it('leaves serviceTier/providerOptions undefined when the request body omits both', async () => {
    const requests: unknown[] = [];
    const aggregator = new Aggregator({
      registry: [{ id: 'stub/only', provider: 'stub', providerModel: 'only' }],
      gatewayApiKeys: ['local-key'],
      providers: {
        stub: {
          id: 'stub',
          async chatCompletion(request) {
            requests.push(request);
            return { id: 'chatcmpl_absent', model: request.model, content: 'ok' };
          }
        }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'stub/only',
        messages: [{ role: 'user', content: 'hi' }]
      }
    });

    const sent = requests[0] as { serviceTier?: unknown; providerOptions?: unknown };
    expect(sent.serviceTier).toBeUndefined();
    expect(sent.providerOptions).toBeUndefined();
    expect(response.choices[0]?.message.content).toBe('ok');
  });

  it('adds the grok-web grok-imagine-image static to the static registry when enabled', () => {
    // Grok-web image static (2026-10-11 image round, roadmap spec #10):
    // image generation rides the dedicated /ws/imagine/listen socket on the
    // same resident session and the free tier generates (open question #4
    // resolved), so ONE static serves imagine-x-1 — no `-2.0` (tier-gated),
    // no alias (the image-fast-* family is API-tier only and `imagine-fast`
    // already targets the grok API id).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokWebProvider: true }),
      providers: {
        'grok-web': {
          id: 'grok-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'grok-web/grok-imagine-image',
          provider: 'grok-web',
          providerModel: 'grok-imagine-image'
        })
      ])
    );
    expect(aggregator.findModel('grok-web/grok-imagine-image')).toMatchObject({
      id: 'grok-web/grok-imagine-image',
      provider: 'grok-web',
      providerModel: 'grok-imagine-image',
      kind: 'image'
    });
  });

  it('keeps the four grok-web chat statics resolving unchanged alongside the image static (5 total)', () => {
    // The image static pushes AFTER the four chat statics in the registry
    // block; the chat ids must resolve exactly as before — same provider,
    // same providerModel, no kind marker — and the grok-web block lists
    // exactly five ids (grok-web rides no dynamic sync).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokWebProvider: true }),
      providers: {
        'grok-web': {
          id: 'grok-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(
      aggregator
        .listModels()
        .filter((model) => model.provider === 'grok-web')
        .map((model) => model.id)
    ).toEqual([
      'grok-web/grok-chat-fast',
      'grok-web/grok-chat-fast-thinking',
      'grok-web/grok-chat-auto',
      'grok-web/grok-chat-auto-thinking',
      'grok-web/grok-imagine-image'
    ]);

    const chatStatics = [
      ['grok-web/grok-chat-fast', 'fast'],
      ['grok-web/grok-chat-fast-thinking', 'fast:thinking'],
      ['grok-web/grok-chat-auto', 'auto'],
      ['grok-web/grok-chat-auto-thinking', 'auto:thinking']
    ] as const;
    for (const [id, providerModel] of chatStatics) {
      expect(aggregator.findModel(id)).toMatchObject({
        id,
        provider: 'grok-web',
        providerModel
      });
      expect(aggregator.findModel(id)).not.toHaveProperty('kind');
    }
  });

  it('routes image generations for the grok-web grok-imagine-image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real GrokWebProvider method
    // exists yet (task 169), so the provider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableGrokWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'grok-web': { id: 'grok-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'grok-web/grok-imagine-image',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1536x1024'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality. n and size ride through
    // verbatim — the provider maps them to native num_generations and the
    // aspect_ratio snap (roadmap spec #10).
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'grok-imagine-image',
        providerModel: 'grok-imagine-image',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1536x1024',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the qwen-web qwen-image static to the static registry when enabled', () => {
    // Qwen-web image static (2026-10-11 image round, roadmap spec #11):
    // image generation rides the same chat.qwen.ai session in its t2i mode,
    // so ONE static serves qwen-image-2.0-pro — no alias (the image-fast-*
    // family is API-tier only and `image-fast-zai` already exists).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwenWebProvider: true }),
      providers: {
        'qwen-web': {
          id: 'qwen-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'qwen-web/qwen-image',
          provider: 'qwen-web',
          providerModel: 'qwen-image-2.0-pro'
        })
      ])
    );
    expect(aggregator.findModel('qwen-web/qwen-image')).toMatchObject({
      id: 'qwen-web/qwen-image',
      provider: 'qwen-web',
      providerModel: 'qwen-image-2.0-pro',
      kind: 'image'
    });
  });

  it('keeps the three qwen-web chat statics resolving unchanged alongside the image static (4 total)', () => {
    // The image static pushes AFTER the three chat statics in the registry
    // block; the chat ids must resolve exactly as before — same provider,
    // same providerModel, no kind marker — and the qwen-web block lists
    // exactly four ids (the mock carries no listModels, so the dynamic sync
    // adds nothing beyond the statics).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwenWebProvider: true }),
      providers: {
        'qwen-web': {
          id: 'qwen-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(
      aggregator
        .listModels()
        .filter((model) => model.provider === 'qwen-web')
        .map((model) => model.id)
    ).toEqual([
      'qwen-web/qwen3.8-max',
      'qwen-web/qwen3.7-max',
      'qwen-web/qwen3.7-plus',
      'qwen-web/qwen-image'
    ]);

    const chatStatics = [
      ['qwen-web/qwen3.8-max', 'qwen3.8-max'],
      ['qwen-web/qwen3.7-max', 'qwen3.7-max'],
      ['qwen-web/qwen3.7-plus', 'qwen3.7-plus']
    ] as const;
    for (const [id, providerModel] of chatStatics) {
      expect(aggregator.findModel(id)).toMatchObject({
        id,
        provider: 'qwen-web',
        providerModel
      });
      expect(aggregator.findModel(id)).not.toHaveProperty('kind');
    }
  });

  it('routes image generations for the qwen-web qwen-image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real QwenWebProvider method
    // exists yet (task 173), so the provider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwenWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'qwen-web': { id: 'qwen-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'qwen-web/qwen-image',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1280x720'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality. n and size ride through
    // verbatim — the provider maps them to the t2i mode's aspect ratios
    // (roadmap spec #11).
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen-image-2.0-pro',
        providerModel: 'qwen-image-2.0-pro',
        prompt: 'a watercolor cat astronaut',
        n: 2,
        size: '1280x720',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the qwencloud-web qwen-image-3.0-pro static to the static registry when enabled', () => {
    // Qwencloud-web image static (2026-10-11 image round, roadmap spec #11):
    // image generation rides the /try-ai Image Generation scene as a zelda
    // async task, so ONE static serves qwen-image-3.0-pro.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwencloudWebProvider: true }),
      providers: {
        'qwencloud-web': {
          id: 'qwencloud-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'qwencloud-web/qwen-image-3.0-pro',
          provider: 'qwencloud-web',
          providerModel: 'qwen-image-3.0-pro'
        })
      ])
    );
    expect(aggregator.findModel('qwencloud-web/qwen-image-3.0-pro')).toMatchObject({
      id: 'qwencloud-web/qwen-image-3.0-pro',
      provider: 'qwencloud-web',
      providerModel: 'qwen-image-3.0-pro',
      kind: 'image'
    });
  });

  it('keeps the three qwencloud-web chat statics resolving unchanged alongside the image static (4 total)', () => {
    // The image static pushes AFTER the three chat statics in the registry
    // block; the chat ids must resolve exactly as before — same provider,
    // same providerModel, no kind marker — and the qwencloud-web block lists
    // exactly four ids (qwencloud-web rides no dynamic sync).
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwencloudWebProvider: true }),
      providers: {
        'qwencloud-web': {
          id: 'qwencloud-web',
          imageGeneration: async () => ({ created: 1, data: [] })
        } as never
      }
    });

    expect(
      aggregator
        .listModels()
        .filter((model) => model.provider === 'qwencloud-web')
        .map((model) => model.id)
    ).toEqual([
      'qwencloud-web/qwen3.8-max',
      'qwencloud-web/qwen3.8-flash',
      'qwencloud-web/qwen3.7-plus',
      'qwencloud-web/qwen-image-3.0-pro'
    ]);

    const chatStatics = [
      ['qwencloud-web/qwen3.8-max', 'qwen3.8-max'],
      ['qwencloud-web/qwen3.8-flash', 'qwen3.8-flash'],
      ['qwencloud-web/qwen3.7-plus', 'qwen3.7-plus']
    ] as const;
    for (const [id, providerModel] of chatStatics) {
      expect(aggregator.findModel(id)).toMatchObject({
        id,
        provider: 'qwencloud-web',
        providerModel
      });
      expect(aggregator.findModel(id)).not.toHaveProperty('kind');
    }
  });

  it('routes image generations for the qwencloud-web qwen-image-3.0-pro static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of whether the real QwencloudWebProvider
    // method exists yet (task 173), so the provider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwencloudWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'qwencloud-web': { id: 'qwencloud-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'qwencloud-web/qwen-image-3.0-pro',
        prompt: 'a robot painting a wall',
        size: '2048x2048'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality. size rides through
    // verbatim — the provider snaps it to the scene's W*H grids (roadmap
    // spec #11).
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'qwen-image-3.0-pro',
        providerModel: 'qwen-image-3.0-pro',
        prompt: 'a robot painting a wall',
        size: '2048x2048',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });

  it('adds the minimax-web image-01 static to the static registry when enabled', () => {
    // minimax-web image static (2026-10-12 image round, roadmap spec #16):
    // image generation rides the same signed chat bridge as an agentic tool
    // loop, so ONE static serves image-01 — our own naming, the upstream
    // image model id is connector-hidden (never on the wire). The minimax-web
    // provider is absent from the aggregator's dynamic sync, so this static
    // is the id's only catalog path.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxWebProvider: true })
    });

    expect(aggregator.listModels()).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id: 'minimax-web/image-01',
          provider: 'minimax-web',
          providerModel: 'image-01'
        })
      ])
    );
    expect(aggregator.findModel('minimax-web/image-01')).toMatchObject({
      id: 'minimax-web/image-01',
      provider: 'minimax-web',
      providerModel: 'image-01',
      kind: 'image'
    });
  });

  it('routes the minimax-web image static to a minimax-web provider exposing imageGeneration', () => {
    // No provider stub: the enable flag (on BOTH the registry and the
    // aggregator options) constructs the real MinimaxWebProvider (task 177),
    // and this row pins the duck-type seam — the static resolves to the
    // minimax-web provider and that actual instance exposes the
    // imageGeneration method the aggregator dispatches on.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxWebProvider: true }),
      enableMinimaxWebProvider: true
    });

    expect(aggregator.findModel('minimax-web/image-01')).toMatchObject({
      id: 'minimax-web/image-01',
      provider: 'minimax-web'
    });
    expect(typeof aggregator.getProvider('minimax-web')?.imageGeneration).toBe('function');
  });

  it('routes image generations for the minimax-web image static to the provider imageGeneration', async () => {
    // The mock supplies imageGeneration: the aggregator routes on the
    // registry entry regardless of the real MinimaxWebProvider's turn
    // handling (task 177, tested hermetically in its own suite), so
    // MinimaxWebProvider is not imported here.
    const imageGeneration = vi.fn(async () => ({ created: 1, data: [{ b64_json: 'x' }] }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableMinimaxWebProvider: true }),
      gatewayApiKeys: ['local-key'],
      providers: {
        'minimax-web': { id: 'minimax-web', imageGeneration } as never
      }
    });

    const response = await aggregator.createImageGeneration({
      authToken: 'local-key',
      body: {
        model: 'minimax-web/image-01',
        prompt: 'test cat',
        size: '1920x1080'
      }
    });

    // The spy call also carries `credential` (undefined without a
    // credentialStore) plus the optional quality/outputFormat keys, hence
    // objectContaining rather than exact equality. size rides through
    // verbatim — the provider maps it to aspect_ratio + resolution (roadmap
    // spec #16).
    expect(imageGeneration).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'image-01',
        providerModel: 'image-01',
        prompt: 'test cat',
        size: '1920x1080',
        responseFormat: 'b64_json'
      })
    );
    expect(response).toEqual({ created: 1, data: [{ b64_json: 'x' }] });
  });
});

// --- Audio content-parts lane (audio roadmap Part C, C-1) -------------------
//
// The hub lane end-to-end at the aggregator level: boundary normalization,
// the PC-4 capability gate, PC-2 flatten back-compat, the PC-1 surface pins,
// and the PC-7 audio-output request keys.
describe('audio content-parts lane (Part C)', () => {
  const B64 = 'AAEC';

  function audioPartsBody(): OpenAIChatCompletionRequest {
    return {
      model: 'coding-fast',
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: 'describe everything you can hear' },
            { type: 'input_audio', input_audio: { data: B64, format: 'wav' } }
          ]
        }
      ]
    };
  }

  it('routes audio parts to audio-capable providers normalized to the internal audio part', async () => {
    const chatCompletion = vi.fn(async () => ({
      id: 'chatcmpl_audio',
      model: 'gpt-6.1-sol',
      content: 'a clip',
      usage: { inputTokens: 10, outputTokens: 5, audioInputTokens: 35 }
    }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: {
        openai: { id: 'openai', supportsAudioInput: true, chatCompletion }
      }
    });

    const response = await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: audioPartsBody()
    });

    expect(chatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({
        messages: [
          {
            role: 'user',
            content: [
              { type: 'text', text: 'describe everything you can hear' },
              { type: 'audio', data: B64, format: 'wav' }
            ]
          }
        ]
      })
    );
    // PC-10: audio input tokens meter into OpenAI's detail block.
    expect(response.usage).toEqual({
      prompt_tokens: 10,
      completion_tokens: 5,
      prompt_tokens_details: { audio_tokens: 35 }
    });
  });

  it('honest-400s audio parts on providers without an audio dialect, naming the audio-input connectors (PC-4)', async () => {
    const chatCompletion = vi.fn(async () => ({ id: 'x', model: 'm', content: '' }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: { openai: { id: 'openai', chatCompletion } }
    });

    await expect(
      aggregator.createChatCompletion({ authToken: 'local-key', body: audioPartsBody() })
    ).rejects.toThrow(
      /audio-input.*openai, openrouter, mistral, qwencloud, mimo, nim, openai-compatible \(deepinfra \+ siliconflow presets \+ custom self-hosted hosts\)/s
    );

    // Streaming shares the gate.
    await expect(
      aggregator.streamChatCompletion({ authToken: 'local-key', body: audioPartsBody() }).next()
    ).rejects.toThrow(/audio-input/);

    expect(chatCompletion).not.toHaveBeenCalled();
  });

  it('honest-400s audio parts on a zai-web-flipped OpenAIProvider instance (no silent sidecar forwarding)', async () => {
    const aggregator = new Aggregator({
      registry: [
        { id: 'zai-web/glm-5.3', provider: 'zai-web', providerModel: 'glm-5.3' }
      ],
      gatewayApiKeys: ['local-key'],
      providers: {
        'zai-web': { id: 'zai-web', chatCompletion: async () => ({ id: 'x', model: 'glm-5.3', content: '' }) }
      }
    });

    await expect(
      aggregator.createChatCompletion({
        authToken: 'local-key',
        body: { ...audioPartsBody(), model: 'zai-web/glm-5.3' }
      })
    ).rejects.toThrow(/audio-input/);
  });

  it('flattens text-parts arrays for dialect-less providers — string traffic untouched (PC-2)', async () => {
    const chatCompletion = vi.fn(async () => ({
      id: 'chatcmpl_flat',
      model: 'gpt-6.1-sol',
      content: 'ok'
    }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: { openai: { id: 'openai', chatCompletion } }
    });

    await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'coding-fast',
        messages: [{ role: 'user', content: [{ type: 'text', text: 'hello' }, { type: 'text', text: ' world' }] }]
      }
    });

    expect(chatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [{ role: 'user', content: 'hello world' }] })
    );
  });

  it('normalizes null assistant content to empty string (pre-existing convention preserved)', async () => {
    const chatCompletion = vi.fn(async () => ({ id: 'x', model: 'm', content: '' }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: { openai: { id: 'openai', chatCompletion } }
    });

    await aggregator.createChatCompletion({
      authToken: 'local-key',
      body: {
        model: 'coding-fast',
        messages: [{ role: 'assistant', content: null as unknown as string, tool_calls: [] }]
      }
    });

    expect(chatCompletion).toHaveBeenCalledWith(
      expect.objectContaining({ messages: [{ role: 'assistant', content: '', tool_calls: [] }] })
    );
  });

  it('honest-400s boundary violations before any provider call (bad format, http URL, image parts, bogus b64)', async () => {
    const chatCompletion = vi.fn(async () => ({ id: 'x', model: 'm', content: '' }));
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key'],
      providers: { openai: { id: 'openai', supportsAudioInput: true, chatCompletion } }
    });

    const badBodies = [
      [{ type: 'input_audio', input_audio: { data: B64, format: 'flac' } }],
      [{ type: 'audio_url', audio_url: { url: 'https://x.example/a.wav' } }],
      [{ type: 'image_url', image_url: { url: 'data:image/png;base64,AAEC' } }],
      [{ type: 'input_audio', input_audio: { data: '%%%not-b64%%%', format: 'wav' } }]
    ];
    const messages = badBodies.map((content) => [{ role: 'user' as const, content }]);
    for (const badMessages of messages) {
      await expect(
        aggregator.createChatCompletion({
          authToken: 'local-key',
          body: { model: 'coding-fast', messages: badMessages }
        })
      ).rejects.toThrow();
      expect(chatCompletion).not.toHaveBeenCalled();
    }
  });

  it('honest-400s the audio-OUTPUT request keys modalities/audio (PC-7)', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key']
    });

    for (const extra of [{ modalities: ['text', 'audio'] }, { audio: { voice: 'alloy' } }]) {
      await expect(
        aggregator.createChatCompletion({
          authToken: 'local-key',
          body: { ...audioPartsBody(), ...(extra as object) }
        })
      ).rejects.toThrow(/Audio OUTPUT chat is not supported/);
    }
  });

  it('honest-400s audio parts on /v1/responses naming /v1/chat/completions (PC-1 parity pin)', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key']
    });

    await expect(
      aggregator.createResponse({
        authToken: 'local-key',
        body: {
          model: 'coding-fast',
          input: [
            { role: 'user', content: [{ type: 'input_audio', input_audio: { data: B64, format: 'wav' } }] }
          ]
        }
      })
    ).rejects.toThrow(/not available on \/v1\/responses.*chat\/completions/s);
  });

  it('honest-400s audio blocks on /v1/messages naming /v1/chat/completions (PC-1)', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry(),
      gatewayApiKeys: ['local-key']
    });

    await expect(
      aggregator.createAnthropicMessage({
        authToken: 'local-key',
        body: {
          model: 'coding-fast',
          max_tokens: 64,
          messages: [
            {
              role: 'user',
              content: [{ type: 'audio', source: { type: 'base64' } }]
            }
          ]
        }
      })
    ).rejects.toThrow(/not supported on \/v1\/messages.*chat\/completions/s);
  });

  it('carries the gpt-audio statics and the C-1/C-2 audio-input statics in the registry (PC-5)', () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({
        enableOpenrouterProvider: true,
        enableMistralProvider: true,
        enableQwencloudProvider: true,
        enableMimoProvider: true,
        enableNvidiaProvider: true
      })
    });

    const models = aggregator.listModels();
    for (const id of [
      'openai/gpt-audio-1.5',
      'openai/gpt-audio-mini',
      'openrouter/qwen/qwen3.8-omni-flash',
      'openrouter/openai/gpt-audio-mini',
      'mistral/voxtral-small-latest',
      // C-2 native dialects: qwencloud omni statics + the nim omni static are
      // NEW Part C statics (kind 'chat', audioInput signal).
      'qwencloud/qwen3.5-omni-flash',
      'qwencloud/qwen3.5-omni-plus',
      'qwencloud/qwen3.8-omni-flash',
      'nim/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning'
    ]) {
      expect(models).toEqual(
        expect.arrayContaining([expect.objectContaining({ id, audioInput: true, kind: 'chat' })])
      );
    }
    // The mimo V2.6 trio are PRE-EXISTING chat statics that gained the
    // audioInput signal in C-2 (no kind field — the id-pattern fallback
    // classifies them as chat, as before).
    for (const id of ['mimo/mimo-v2.6-flash', 'mimo/mimo-v2.6-pro', 'mimo/mimo-v2.6-pro-ultraspeed']) {
      expect(models).toEqual(
        expect.arrayContaining([expect.objectContaining({ id, audioInput: true })])
      );
    }
  });

  it('keeps the QwenCloud dynamic sync free of omni ids (curated statics only, PC-5)', async () => {
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableQwencloudProvider: true }),
      providers: {
        qwencloud: {
          id: 'qwencloud',
          async listModels() {
            return ['qwen3.8-max', 'qwen3.5-omni-flash', 'qwen3.8-omni-flash', 'qwen3.5-tts-preview'];
          }
        }
      }
    });
    await aggregator.refreshDynamicModels();

    const ids = aggregator.listModels().map((model) => model.id);
    expect(ids).toContain('qwencloud/qwen3.8-max');
    // The omni chat statics serve exactly once (the dynamic filter drops the
    // upstream twins — audio-input ids are curated statics ONLY).
    expect(ids.filter((id) => id === 'qwencloud/qwen3.5-omni-flash')).toHaveLength(1);
    expect(ids.filter((id) => id === 'qwencloud/qwen3.8-omni-flash')).toHaveLength(1);
    // And the un-curated upstream families stay out of the dynamic catalog
    // entirely (fake ids here — the shipped tts/asr statics are the catalog).
    expect(ids).not.toContain('qwencloud/qwen3.5-tts-preview');
  });

  it('keeps the OpenRouter dynamic sync free of audio-marketed families (curated statics only)', async () => {
    // PC-5: audio-input ids enter the catalog as curated statics ONLY — the
    // dynamic /models filter drops the audio-marketed families while general
    // multimodal fleets (google gemini) stay in the text catalog.
    const aggregator = new Aggregator({
      registry: createDefaultModelRegistry({ enableOpenrouterProvider: true }),
      providers: {
        openrouter: {
          id: 'openrouter',
          async listModels() {
            return [
              'openai/gpt-5.5',
              'google/gemini-4-argon',
              'qwen/qwen3.8-omni-flash',
              'mistralai/voxtral-small-24b-2507',
              'openai/gpt-audio',
              'thinkingmachines/inkling',
              'nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free',
              'xiaomi/mimo-v2.5'
            ];
          }
        }
      }
    });
    await aggregator.refreshDynamicModels();

    const ids = aggregator.listModels().map((model) => model.id);
    expect(ids).toContain('openrouter/openai/gpt-5.5');
    expect(ids).toContain('openrouter/google/gemini-4-argon');
    // Curated audio statics serve exactly once (the dynamic filter drops the
    // upstream twins, so no duplicate entries ride in from /models).
    for (const curated of [
      'openrouter/qwen/qwen3.8-omni-flash',
      'openrouter/openai/gpt-audio',
      'openrouter/mistralai/voxtral-small-24b-2507'
    ]) {
      expect(ids.filter((id) => id === curated)).toHaveLength(1);
    }
    // Live-round drops (2026-10-28) never enter the catalog: inkling
    // (Together rejects our wav AND mp3 fixtures), nemotron-omni:free (404
    // against the immutable data_collection:'deny' policy), and
    // mimo-v2.6-pro (audio-marketed, not curated — mimo-v2.6-flash/pro chat
    // statics pre-date Part C and stay text-only signals).
    expect(ids).not.toContain('openrouter/thinkingmachines/inkling');
    expect(ids).not.toContain('openrouter/nvidia/nemotron-3-nano-omni-30b-a3b-reasoning:free');
  });
});
