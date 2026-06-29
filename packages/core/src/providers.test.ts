import { afterEach, describe, expect, it, vi } from 'vitest';
import { AnthropicProvider, OpenAIProvider } from './providers.js';

describe('OpenAIProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses OAuth bearer headers for chat completions', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test',
          model: 'gpt-5.5',
          choices: [{ message: { content: 'hello from oauth' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai',
        type: 'oauth',
        value: 'openai-oauth-test'
      },
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('hello from oauth');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer openai-oauth-test',
        'content-type': 'application/json'
      })
    );
  });

  it('uses OAuth bearer headers for Responses API requests', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'resp_test',
          model: 'gpt-5.5',
          output_text: 'hello from responses oauth'
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai',
        type: 'oauth',
        value: 'openai-oauth-test'
      },
      input: 'hello'
    });

    expect(response.content).toBe('hello from responses oauth');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer openai-oauth-test',
        'content-type': 'application/json'
      })
    );
  });

  it('preserves OpenAI API-key bearer headers', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'chatcmpl_test',
          model: 'gpt-5.5',
          choices: [{ message: { content: 'hello from api key' } }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new OpenAIProvider();
    await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai',
        type: 'api-key',
        value: 'sk-openai-test'
      },
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-openai-test',
        'content-type': 'application/json'
      })
    );
  });

  it('extracts Responses API text from nested output content', async () => {
    vi.stubGlobal(
      'fetch',
      vi.fn(async () => {
        return new Response(
          JSON.stringify({
            id: 'resp_test',
            model: 'gpt-5.5-2026-04-23',
            output: [
              {
                type: 'message',
                content: [
                  {
                    type: 'output_text',
                    text: 'Hello from nested output.'
                  }
                ]
              }
            ]
          }),
          { status: 200, headers: { 'content-type': 'application/json' } }
        );
      })
    );

    const provider = new OpenAIProvider();
    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      input: 'hello'
    });

    expect(response.content).toBe('Hello from nested output.');
  });
});

describe('AnthropicProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('uses OAuth bearer headers and prefixes string system prompts for OAuth credentials', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'hello from oauth' }],
          usage: { input_tokens: 12, output_tokens: 4 }
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    const response = await provider.messages({
      model: 'claude-sonnet-4-6',
      providerModel: 'claude-sonnet-4-6',
      credential: {
        provider: 'anthropic',
        type: 'oauth',
        value: 'sk-ant-oat01-test'
      },
      maxTokens: 256,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }]
    });

    expect(response.content).toBe('hello from oauth');
    expect(fetchMock).toHaveBeenCalledTimes(1);
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        authorization: 'Bearer sk-ant-oat01-test',
        'anthropic-beta': 'claude-code-20250219,oauth-2025-04-20',
        'user-agent': 'claude-cli/2.1.75',
        'x-app': 'cli'
      })
    );
    expect(init.headers).not.toHaveProperty('x-api-key');
    expect(JSON.parse(String(init.body))).toEqual(
      expect.objectContaining({
        system: [
          {
            type: 'text',
            text: "You are Claude Code, Anthropic's official CLI for Claude."
          },
          { type: 'text', text: 'Reply briefly.' }
        ]
      })
    );
  });

  it('preserves Anthropic API-key request headers', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          id: 'msg_test',
          model: 'claude-sonnet-4-6',
          content: [{ type: 'text', text: 'hello from api key' }]
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });
    vi.stubGlobal('fetch', fetchMock);

    const provider = new AnthropicProvider();
    await provider.messages({
      model: 'claude-sonnet-4-6',
      providerModel: 'claude-sonnet-4-6',
      credential: {
        provider: 'anthropic',
        type: 'api-key',
        value: 'sk-ant-api03-test'
      },
      maxTokens: 256,
      system: 'Reply briefly.',
      messages: [{ role: 'user', content: 'hello' }]
    });

    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(init.headers).toEqual(
      expect.objectContaining({
        'x-api-key': 'sk-ant-api03-test',
        'anthropic-version': '2023-06-01',
        'content-type': 'application/json'
      })
    );
    expect(init.headers).not.toHaveProperty('authorization');
    expect(init.headers).not.toHaveProperty('anthropic-beta');
  });
});
