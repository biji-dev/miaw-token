import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProviderAdapter, ProviderCredential } from '@miaw-token/core';
import { InvalidRequestError, ModelNotFoundError } from '@miaw-token/core';
import { MiawAI } from './miaw-ai.js';
import type { CredentialStore } from '@miaw-token/core';

const emptyFallbackStore: CredentialStore = { getCredential: () => undefined };

interface RecordedCall {
  kind: 'chat' | 'messages';
  credential?: ProviderCredential;
  messages: Array<{ role: string; content: string }>;
  system?: string | Array<{ type: string; text: string }>;
  maxTokens?: number;
}

function fakeChatProvider(
  id: string,
  respond: (call: RecordedCall) => string
): { adapter: ProviderAdapter; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const adapter: ProviderAdapter = {
    id,
    chatCompletion: async (request) => {
      const call: RecordedCall = {
        kind: 'chat',
        credential: request.credential,
        messages: request.messages,
        maxTokens: request.maxTokens
      };
      calls.push(call);
      return {
        id: `chat_${calls.length}`,
        model: request.providerModel,
        content: respond(call),
        usage: { inputTokens: 7, outputTokens: 11 }
      };
    }
  };
  return { adapter, calls };
}

function fakeMessagesProvider(
  id: string,
  respond: (call: RecordedCall) => string
): { adapter: ProviderAdapter; calls: RecordedCall[] } {
  const calls: RecordedCall[] = [];
  const adapter: ProviderAdapter = {
    id,
    messages: async (request) => {
      const call: RecordedCall = {
        kind: 'messages',
        credential: request.credential,
        messages: request.messages,
        system: request.system as string | undefined,
        maxTokens: request.maxTokens
      };
      calls.push(call);
      return {
        id: `msg_${calls.length}`,
        model: request.providerModel,
        content: respond(call),
        usage: { inputTokens: 5, outputTokens: 9 }
      };
    },
    streamMessages: async function* (request) {
      yield {
        type: 'content_block_delta',
        data: { delta: { type: 'text_delta', text: `hello ${request.messages[0]?.content}` } }
      };
    }
  };
  return { adapter, calls };
}

describe('MiawAI.generate', () => {
  it('routes through the chat capability and returns a unified result', async () => {
    const { adapter, calls } = fakeChatProvider('zai-fake', () => 'glm says hi');
    const ai = new MiawAI({
      enableZaiSubscriptionProvider: true,
      providers: { 'zai-subscription': adapter },
      registry: [
        { id: 'zai/glm-test', provider: 'zai-subscription', providerModel: 'glm-test' }
      ],
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    const result = await ai.generate({ model: 'zai/glm-test', prompt: 'hi' });

    expect(result).toMatchObject({
      object: 'ai.generation',
      model: 'zai/glm-test',
      provider: 'zai-subscription',
      content: 'glm says hi',
      usage: { inputTokens: 7, outputTokens: 11 },
      finishReason: 'stop'
    });
    expect(calls[0]?.messages).toEqual([{ role: 'user', content: 'hi' }]);
  });

  it('falls back to the messages capability for messages-only providers', async () => {
    const { adapter, calls } = fakeMessagesProvider('anthropic-fake', () => 'claude says hi');
    const ai = new MiawAI({
      providers: { anthropic: adapter },
      registry: [
        { id: 'anthropic/claude-test', provider: 'anthropic', providerModel: 'claude-test' }
      ],
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    const result = await ai.generate({
      model: 'anthropic/claude-test',
      messages: [
        { role: 'user', content: 'hi' },
        { role: 'assistant', content: 'hello' },
        { role: 'user', content: 'bye' }
      ],
      system: 'Be terse.'
    });

    expect(result).toMatchObject({
      provider: 'anthropic',
      content: 'claude says hi',
      usage: { inputTokens: 5, outputTokens: 9 },
      finishReason: 'stop'
    });
    expect(calls[0]?.kind).toBe('messages');
    expect(calls[0]?.system).toBe('Be terse.');
    expect(calls[0]?.maxTokens).toBe(4096);
    expect(calls[0]?.messages).toEqual([
      { role: 'user', content: 'hi' },
      { role: 'assistant', content: 'hello' },
      { role: 'user', content: 'bye' }
    ]);
  });

  it('rejects a provider that does not match the model', async () => {
    const { adapter } = fakeChatProvider('zai-fake', () => 'x');
    const ai = new MiawAI({
      providers: { 'zai-subscription': adapter },
      registry: [
        { id: 'zai/glm-test', provider: 'zai-subscription', providerModel: 'glm-test' }
      ],
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    await expect(
      ai.generate({ model: 'zai/glm-test', provider: 'openai', prompt: 'hi' })
    ).rejects.toMatchObject({
      constructor: InvalidRequestError,
      statusCode: 400,
      message: expect.stringContaining('belongs to provider "zai-subscription"')
    });
  });

  it('requires exactly one of prompt or messages', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });

    await expect(
      ai.generate({ model: 'openai/gpt-test', prompt: 'hi', messages: [{ role: 'user', content: 'hi' }] })
    ).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(ai.generate({ model: 'openai/gpt-test' })).rejects.toBeInstanceOf(
      InvalidRequestError
    );
  });

  it('surfaces unknown models as 404', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });
    await expect(ai.generate({ model: 'nope', prompt: 'hi' })).rejects.toBeInstanceOf(
      ModelNotFoundError
    );
  });

  it('passes lib credentials through to the adapter', async () => {
    const { adapter, calls } = fakeChatProvider('zai-fake', () => 'ok');
    const ai = new MiawAI({
      providers: { 'zai-subscription': adapter },
      registry: [
        { id: 'zai/glm-test', provider: 'zai-subscription', providerModel: 'glm-test' }
      ],
      credentials: {
        'zai-subscription': { type: 'api-key', value: 'sk-test-key' }
      },
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    await ai.generate({ model: 'zai/glm-test', prompt: 'hi' });
    expect(calls[0]?.credential).toMatchObject({ type: 'api-key', value: 'sk-test-key' });
  });
});

describe('MiawAI anthropic bridge (real provider, stubbed upstream)', () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  // Verbatim Anthropic Messages SSE lifecycle: thinking delta, two text
  // deltas, end_turn with output_tokens 7 (prompt = 12 + 3 + 5 = 20).
  const ANTHROPIC_SSE_FIXTURE = `event: message_start
data: {"type":"message_start","message":{"id":"msg_srv_01","type":"message","role":"assistant","model":"claude-sonnet-5-5","content":[],"stop_reason":null,"usage":{"input_tokens":12,"output_tokens":1,"cache_creation_input_tokens":3,"cache_read_input_tokens":5}}}

event: content_block_start
data: {"type":"content_block_start","index":0,"content_block":{"type":"thinking","thinking":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":0,"delta":{"type":"thinking_delta","thinking":"pondering"}}

event: content_block_stop
data: {"type":"content_block_stop","index":0}

event: content_block_start
data: {"type":"content_block_start","index":1,"content_block":{"type":"text","text":""}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"Hel"}}

event: content_block_delta
data: {"type":"content_block_delta","index":1,"delta":{"type":"text_delta","text":"lo"}}

event: content_block_stop
data: {"type":"content_block_stop","index":1}

event: message_delta
data: {"type":"message_delta","delta":{"stop_reason":"end_turn","stop_sequence":null},"usage":{"output_tokens":7}}

event: message_stop
data: {"type":"message_stop"}
`;

  /** Offline MiawAI running the REAL AnthropicProvider behind a stubbed fetch. */
  function bridgeAi(): MiawAI {
    return new MiawAI({
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore,
      // Static catalogs only, so the fetch mock sees exactly the upstream call.
      dynamicModelProviders: [],
      credentials: {
        anthropic: { provider: 'anthropic', type: 'api-key', value: 'sk-ant-local-test' }
      }
    });
  }

  it('generates through the real provider with the request translated to Messages', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(
        JSON.stringify({
          id: 'msg_lib_01',
          type: 'message',
          role: 'assistant',
          model: 'claude-sonnet-5-5',
          content: [{ type: 'text', text: 'pong' }],
          stop_reason: 'end_turn',
          usage: { input_tokens: 9, output_tokens: 3 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );
    vi.stubGlobal('fetch', fetchMock);
    const ai = bridgeAi();

    const result = await ai.generate({ model: 'anthropic/claude-sonnet-5-5', prompt: 'hello' });

    expect(result).toMatchObject({
      object: 'ai.generation',
      model: 'anthropic/claude-sonnet-5-5',
      provider: 'anthropic',
      content: 'pong',
      usage: { inputTokens: 9, outputTokens: 3 },
      finishReason: 'stop'
    });
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      'https://api.anthropic.com/v1/messages',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({ 'x-api-key': 'sk-ant-local-test' })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'claude-sonnet-5-5',
      max_tokens: 4096,
      messages: [{ role: 'user', content: 'hello' }]
    });
  });

  it('streams through the real provider as unified deltas with usage', async () => {
    const fetchMock = vi.fn(async () =>
      new Response(ANTHROPIC_SSE_FIXTURE, {
        status: 200,
        headers: { 'content-type': 'text/event-stream' }
      })
    );
    vi.stubGlobal('fetch', fetchMock);
    const ai = bridgeAi();

    const events = [];
    for await (const event of ai.stream({ model: 'anthropic/claude-sonnet-5-5', prompt: 'hello' })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: 'delta', text: 'Hel' },
      { type: 'delta', text: 'lo' },
      { type: 'done', usage: { inputTokens: 20, outputTokens: 7 }, finishReason: 'stop' }
    ]);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).stream).toBe(true);
  });
});

describe('MiawAI.stream', () => {
  it('yields unified deltas for chat providers', async () => {
    const adapter: ProviderAdapter = {
      id: 'zai-fake',
      chatCompletion: async () => ({ id: 'x', model: 'm', content: 'ignored' }),
      streamChatCompletion: async function* () {
        yield {
          type: 'chat.completion.chunk',
          data: { choices: [{ delta: { content: 'Hello' } }] }
        };
        yield {
          type: 'chat.completion.chunk',
          data: { choices: [{ delta: { content: ' world' } }] }
        };
      }
    };
    const ai = new MiawAI({
      providers: { 'zai-subscription': adapter },
      registry: [
        { id: 'zai/glm-test', provider: 'zai-subscription', providerModel: 'glm-test' }
      ],
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    const events = [];
    for await (const event of ai.stream({ model: 'zai/glm-test', prompt: 'hi' })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: 'delta', text: 'Hello' },
      { type: 'delta', text: ' world' },
      { type: 'done', usage: undefined, finishReason: null }
    ]);
  });

  it('yields unified deltas for messages-only providers', async () => {
    const { adapter } = fakeMessagesProvider('anthropic-fake', () => 'x');
    const ai = new MiawAI({
      providers: { anthropic: adapter },
      registry: [
        { id: 'anthropic/claude-test', provider: 'anthropic', providerModel: 'claude-test' }
      ],
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    const events = [];
    for await (const event of ai.stream({ model: 'anthropic/claude-test', prompt: 'there' })) {
      events.push(event);
    }

    expect(events).toEqual([
      { type: 'delta', text: 'hello there' },
      { type: 'done', usage: undefined, finishReason: null }
    ]);
  });
});

describe('MiawAI catalogs and credentials', () => {
  it('lists providers with enabled state, auth, and models', async () => {
    const ai = new MiawAI({
      enableZaiSubscriptionProvider: true,
      runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore
    });

    const providers = await ai.listProviders();
    const byId = Object.fromEntries(providers.map((provider) => [provider.id, provider]));

    expect(byId.openai.enabled).toBe(true);
    expect(byId['zai-subscription'].enabled).toBe(true);
    expect(byId['zai-subscription'].models.map((model) => model.id)).toContain('zai/glm-5.3');
    expect(byId['openai-subscription'].enabled).toBe(false);
    expect(byId.anthropic.auth.preferred).toBe('oauth');
    expect(byId['zai-subscription'].auth.preferred).toBe('api-key');
  });

  it('reports credentialConfigured once a credential is set', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });
    expect(
      (await ai.listProviders()).find((provider) => provider.id === 'openai')
        ?.credentialConfigured
    ).toBe(false);

    await ai.setCredential('openai', { type: 'api-key', value: 'sk-provider-key-9999' });

    expect(
      (await ai.listProviders()).find((provider) => provider.id === 'openai')
        ?.credentialConfigured
    ).toBe(true);
    expect(await ai.describeCredential('openai')).toEqual({
      provider: 'openai',
      configured: true,
      type: 'api-key',
      hint: '***9999',
      source: 'api'
    });
  });

  it('masks credential listings and never exposes values', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });
    await ai.setCredential('zai-subscription', { type: 'api-key', value: 'sk-zai-secret' });

    const listing = await ai.listCredentials();
    const zai = listing.find((entry) => entry.provider === 'zai-subscription');
    expect(zai).toMatchObject({ configured: true, hint: '***cret', source: 'api' });
    expect(JSON.stringify(listing)).not.toContain('sk-zai-secret');
  });

  it('rejects credentials for unknown providers', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });
    await expect(
      ai.setCredential('not-a-provider', { type: 'api-key', value: 'sk-x' })
    ).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('lists models with aliases and provider filter', () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} },
      fallbackCredentialStore: emptyFallbackStore });
    const models = ai.listModels();
    expect(models.find((model) => model.id === 'coding-fast')?.aliases).toContain('openai/gpt-6.1-sol');
    expect(ai.listModels({ provider: 'anthropic' }).every((model) => model.provider === 'anthropic')).toBe(true);
  });
});
