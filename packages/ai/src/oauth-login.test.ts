import { describe, expect, it } from 'vitest';
import type { OpenAISubscriptionCredentials, OpenAISubscriptionCredentialSource } from '@miaw-token/core';
import { InvalidRequestError, UnsupportedOperationError } from '@miaw-token/core';
import { MiawAI } from './miaw-ai.js';
import { startOpenAISubscriptionLogin, completeOpenAISubscriptionLogin } from './oauth-login.js';

function fakeIdToken(claims: Record<string, unknown>): string {
  const payload = Buffer.from(JSON.stringify(claims)).toString('base64url');
  return `header.${payload}.signature`;
}

function fakeTokenFetch() {
  return (async () =>
    new Response(
      JSON.stringify({
        access_token: 'access-token-value',
        refresh_token: 'refresh-token-value',
        expires_in: 3600,
        id_token: fakeIdToken({
          chatgpt_account_id: 'acct-42',
          email: 'user@example.com'
        })
      }),
      { status: 200, headers: { 'content-type': 'application/json' } }
    )) as typeof fetch;
}

function memorySource() {
  let stored: OpenAISubscriptionCredentials | undefined;
  const source: OpenAISubscriptionCredentialSource = {
    read: async () => stored,
    write: async (credentials) => {
      stored = credentials;
    },
    delete: async () => {
      stored = undefined;
    }
  };
  return { source, read: () => stored };
}

describe('oauth login', () => {
  it('starts a PKCE login and builds the authorize URL', () => {
    const pending = startOpenAISubscriptionLogin({
      redirectUri: 'http://localhost:3000/v1/ai/auth/callback'
    });

    expect(pending.provider).toBe('openai-subscription');
    expect(pending.redirectUri).toBe('http://localhost:3000/v1/ai/auth/callback');
    const url = new URL(pending.loginUrl);
    expect(url.origin + url.pathname).toBe('https://auth.openai.com/oauth/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe(pending.redirectUri);
    expect(url.searchParams.get('state')).toBe(pending.state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(pending.verifier).toBeTruthy();
  });

  it('exchanges the code, stores credentials, and validates state', async () => {
    const pending = startOpenAISubscriptionLogin({ redirectUri: 'http://localhost:3000/cb' });
    const { source, read } = memorySource();

    await expect(
      completeOpenAISubscriptionLogin(pending, { code: 'auth-code', state: 'wrong-state' }, {
        fetch: fakeTokenFetch(),
        credentialsSource: source
      })
    ).rejects.toThrow('state mismatch');

    const credentials = await completeOpenAISubscriptionLogin(
      pending,
      { code: 'auth-code', state: pending.state },
      { fetch: fakeTokenFetch(), credentialsSource: source }
    );

    expect(credentials).toMatchObject({
      accessToken: 'access-token-value',
      refreshToken: 'refresh-token-value',
      accountId: 'acct-42',
      email: 'user@example.com'
    });
    expect(read()).toMatchObject({ accessToken: 'access-token-value' });
  });
});

describe('MiawAI login', () => {
  it('startLogin/completeLogin round-trips through pending state', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} } });
    const started = await ai.startLogin(
      'openai-subscription',
      'http://localhost:3000/v1/ai/auth/callback'
    );
    expect(started.loginUrl).toContain('auth.openai.com');

    const { source } = memorySource();
    const result = await ai.completeLogin(
      { code: 'auth-code', state: new URL(started.loginUrl).searchParams.get('state')! },
      { fetch: fakeTokenFetch(), credentialsSource: source }
    );
    expect(result.email).toBe('user@example.com');

    // The pending login is consumed; replaying the callback fails.
    await expect(
      ai.completeLogin(
        { code: 'auth-code', state: new URL(started.loginUrl).searchParams.get('state')! },
        { fetch: fakeTokenFetch(), credentialsSource: source }
      )
    ).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('rejects login for providers without a browser OAuth flow, with guidance', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} } });

    await expect(ai.login('zai-subscription')).rejects.toMatchObject({
      constructor: UnsupportedOperationError,
      message: expect.stringContaining('ZAI_SUBSCRIPTION_API_KEY')
    });
    await expect(ai.login('anthropic')).rejects.toMatchObject({
      constructor: UnsupportedOperationError,
      message: expect.stringContaining('Claude Code')
    });
    await expect(ai.login('not-a-provider')).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('validates callback params', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} } });
    await expect(ai.completeLogin({})).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(
      ai.completeLogin({ code: 'c', state: 'never-started' })
    ).rejects.toBeInstanceOf(InvalidRequestError);
    await expect(ai.completeLogin({ error: 'access_denied' })).rejects.toThrow(
      'OAuth sign-in failed: access_denied'
    );
  });
});
