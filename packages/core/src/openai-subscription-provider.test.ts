import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  OpenAIChatGPTSubscriptionProvider,
  createOpenAISubscriptionLoginUrl,
  exchangeOpenAISubscriptionCode,
  extractOpenAISubscriptionClaims
} from './openai-subscription-provider.js';

describe('OpenAIChatGPTSubscriptionProvider', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('posts Responses requests to the ChatGPT Codex backend with subscription headers', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        [
          'event: response.output_text.delta',
          'data: {"delta":"Hello"}',
          '',
          'event: response.output_text.delta',
          'data: {"delta":" from ChatGPT"}',
          '',
          'event: response.completed',
          'data: {"response":{"id":"resp_123","model":"gpt-5.5","output_text":"Hello from ChatGPT"}}',
          '',
          'data: [DONE]',
          ''
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });
    const provider = new OpenAIChatGPTSubscriptionProvider({
      fetch: fetchMock,
      baseUrl: 'https://chatgpt.test/backend-api/codex',
      originator: 'miaw_token_test'
    });

    const response = await provider.responses({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'access-token',
        metadata: {
          accountId: 'account-123'
        }
      },
      input: 'Say hello.',
      maxOutputTokens: 12
    });

    expect(response).toEqual({
      id: 'resp_123',
      model: 'gpt-5.5',
      content: 'Hello from ChatGPT'
    });
    expect(fetchMock).toHaveBeenCalledWith(
      'https://chatgpt.test/backend-api/codex/responses',
      expect.objectContaining({
        method: 'POST',
        headers: expect.objectContaining({
          authorization: 'Bearer access-token',
          'content-type': 'application/json',
          accept: 'text/event-stream',
          originator: 'miaw_token_test',
          'openai-beta': 'responses=experimental',
          'chatgpt-account-id': 'account-123'
        })
      })
    );
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body))).toEqual({
      model: 'gpt-5.5',
      input: 'Say hello.',
      store: false,
      stream: true
    });
  });

  it('formats chat completions as a single Responses prompt', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        [
          'event: response.completed',
          'data: {"response":{"id":"resp_chat","model":"gpt-5.5","output_text":"Hi."}}',
          ''
        ].join('\n'),
        { status: 200, headers: { 'content-type': 'text/event-stream' } }
      );
    });
    const provider = new OpenAIChatGPTSubscriptionProvider({ fetch: fetchMock });

    const response = await provider.chatCompletion({
      model: 'gpt-5.5',
      providerModel: 'gpt-5.5',
      credential: {
        provider: 'openai-subscription',
        type: 'oauth',
        value: 'access-token'
      },
      messages: [{ role: 'user', content: 'Say hi.' }]
    });

    expect(response.content).toBe('Hi.');
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(JSON.parse(String(init.body)).input).toContain('[USER]\nSay hi.');
  });

  it('throws a helpful error when subscription credentials are missing', async () => {
    const provider = new OpenAIChatGPTSubscriptionProvider();

    await expect(
      provider.responses({
        model: 'gpt-5.5',
        providerModel: 'gpt-5.5',
        input: 'hello'
      })
    ).rejects.toThrow('Run `npm run auth:openai-subscription`');
  });
});

describe('OpenAI subscription OAuth helpers', () => {
  it('builds a PKCE authorize URL for the Codex OAuth client', () => {
    const login = createOpenAISubscriptionLoginUrl({
      redirectUri: 'http://localhost:1455/auth/callback',
      codeChallenge: 'challenge',
      state: 'state-123',
      originator: 'miaw_token'
    });

    expect(login.url.origin).toBe('https://auth.openai.com');
    expect(login.url.searchParams.get('client_id')).toBe('app_EMoamEEZ73f0CkXaXp7hrann');
    expect(login.url.searchParams.get('redirect_uri')).toBe('http://localhost:1455/auth/callback');
    expect(login.url.searchParams.get('scope')).toContain('api.connectors.invoke');
    expect(login.url.searchParams.get('code_challenge')).toBe('challenge');
    expect(login.url.searchParams.get('codex_cli_simplified_flow')).toBe('true');
    expect(login.url.searchParams.get('originator')).toBe('miaw_token');
  });

  it('exchanges an authorization code and extracts account claims', async () => {
    const fetchMock = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          access_token: 'access-token',
          refresh_token: 'refresh-token',
          expires_in: 3600,
          id_token: createJwt({
            chatgpt_account_id: 'account-123',
            email: 'dedi@example.com'
          })
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      );
    });

    const credentials = await exchangeOpenAISubscriptionCode({
      code: 'auth-code',
      codeVerifier: 'verifier',
      redirectUri: 'http://localhost:1455/auth/callback',
      now: () => 1_700_000_000_000,
      fetch: fetchMock
    });

    expect(credentials).toEqual({
      accessToken: 'access-token',
      refreshToken: 'refresh-token',
      expiresAtMs: 1_700_003_600_000,
      accountId: 'account-123',
      email: 'dedi@example.com'
    });
    const [, init] = fetchMock.mock.calls[0] as [string, RequestInit];
    expect(String(init.body)).toContain('grant_type=authorization_code');
    expect(String(init.body)).toContain('code=auth-code');
    expect(String(init.body)).toContain('code_verifier=verifier');
  });

  it('extracts account id from nested auth claims', () => {
    expect(
      extractOpenAISubscriptionClaims(
        createJwt({
          'https://api.openai.com/auth': {
            chatgpt_account_id: 'nested-account'
          }
        })
      )
    ).toEqual({
      accountId: 'nested-account',
      email: undefined
    });
  });
});

function createJwt(payload: Record<string, unknown>): string {
  return [
    Buffer.from(JSON.stringify({ alg: 'none' })).toString('base64url'),
    Buffer.from(JSON.stringify(payload)).toString('base64url'),
    ''
  ].join('.');
}
