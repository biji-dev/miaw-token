import { describe, expect, it } from 'vitest';
import type {
  ClaudeCodeCredentialPayload,
  ClaudeCodeCredentialSource,
  OpenAISubscriptionCredentials,
  OpenAISubscriptionCredentialSource
} from '@miaw-token/core';
import { InvalidRequestError, UnsupportedOperationError } from '@miaw-token/core';
import { MiawAI } from './miaw-ai.js';
import {
  startOpenAISubscriptionLogin,
  completeOpenAISubscriptionLogin,
  startClaudeLogin,
  completeClaudeLogin,
  runClaudeBrowserLogin,
  runOpenAISubscriptionBrowserLogin
} from './oauth-login.js';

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

describe('claude login', () => {
  it('starts a PKCE login against the Anthropic authorize endpoint', () => {
    const pending = startClaudeLogin({
      redirectUri: 'http://localhost:1459/auth/callback'
    });

    expect(pending.provider).toBe('anthropic');
    expect(pending.redirectUri).toBe('http://localhost:1459/auth/callback');
    const url = new URL(pending.loginUrl);
    expect(url.origin + url.pathname).toBe('https://console.anthropic.com/v1/oauth/authorize');
    expect(url.searchParams.get('redirect_uri')).toBe(pending.redirectUri);
    expect(url.searchParams.get('state')).toBe(pending.state);
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(pending.verifier).toBeTruthy();
  });

  it('exchanges the code, stores credentials in the own source, and validates state', async () => {
    const pending = startClaudeLogin({ redirectUri: 'http://localhost:1459/auth/callback' });
    let stored: ClaudeCodeCredentialPayload | undefined;
    const source = {
      read: async () => stored,
      write: async (payload: ClaudeCodeCredentialPayload) => {
        stored = payload;
      }
    };

    await expect(
      completeClaudeLogin(pending, { code: 'auth-code', state: 'wrong-state' }, { credentialsSource: source })
    ).rejects.toThrow('state mismatch');

    const fetch = (async () =>
      new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-value',
          refresh_token: 'sk-ant-ort01-value',
          expires_in: 28_800
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    await expect(
      completeClaudeLogin(pending, { code: 'auth-code', state: pending.state }, { credentialsSource: source, fetch })
    ).resolves.toMatchObject({
      accessToken: 'sk-ant-oat01-value',
      refreshToken: 'sk-ant-ort01-value'
    });
    expect(stored).toMatchObject({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-value' }
    });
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
    await expect(ai.login('codex')).rejects.toMatchObject({
      constructor: UnsupportedOperationError,
      message: expect.stringContaining('codex login')
    });
    await expect(ai.login('not-a-provider')).rejects.toBeInstanceOf(InvalidRequestError);
  });

  it('startLogin/completeLogin round-trips the anthropic provider', async () => {
    const ai = new MiawAI({ runtimeCredentials: { env: {} } });
    const started = await ai.startLogin('anthropic', 'http://localhost:3000/v1/ai/auth/callback');
    expect(started.loginUrl).toContain('console.anthropic.com');

    let stored: ClaudeCodeCredentialPayload | undefined;
    const claudeCredentialsSource = {
      read: async () => stored,
      write: async (payload: ClaudeCodeCredentialPayload) => {
        stored = payload;
      }
    };
    const fetch = (async () =>
      new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-value',
          refresh_token: 'sk-ant-ort01-value',
          expires_in: 28_800
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    await expect(
      ai.completeLogin(
        { code: 'auth-code', state: new URL(started.loginUrl).searchParams.get('state')! },
        { fetch, claudeCredentialsSource }
      )
    ).resolves.toEqual({});
    expect(stored).toMatchObject({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-value' }
    });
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

describe('browser login callback server', () => {
  // These exercise the real localhost callback servers end-to-end: the
  // openBrowser hook replays the OAuth redirect as a browser would, hitting
  // the live server with an HTTP request. Only the token exchange is faked.
  it('completes the ChatGPT browser login through a live callback server', async () => {
    const { source, read } = memorySource();
    const port = 4571;

    await expect(
      runOpenAISubscriptionBrowserLogin({
        ports: [port],
        openBrowser: (url) => {
          const state = new URL(url).searchParams.get('state');
          void fetch(`http://localhost:${port}/auth/callback?code=cb-code&state=${state}`);
        },
        credentialsSource: source,
        fetch: fakeTokenFetch()
      })
    ).resolves.toMatchObject({ email: 'user@example.com' });
    expect(read()).toMatchObject({ accessToken: 'access-token-value' });
  });

  it('completes the Claude browser login through a live callback server', async () => {
    let stored: ClaudeCodeCredentialPayload | undefined;
    const claudeCredentialsSource: ClaudeCodeCredentialSource = {
      read: async () => stored,
      write: async (payload) => {
        stored = payload;
      }
    };
    const port = 4573;
    // Named tokenFetch (not fetch) so the openBrowser hook below still uses
    // the global fetch to reach the live callback server.
    const tokenFetch = (async () =>
      new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-livecb',
          refresh_token: 'sk-ant-ort01-livecb',
          expires_in: 28_800
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )) as typeof fetch;

    await expect(
      runClaudeBrowserLogin({
        ports: [port],
        openBrowser: (url) => {
          const state = new URL(url).searchParams.get('state');
          void fetch(`http://localhost:${port}/auth/callback?code=cb-code&state=${state}`);
        },
        claudeCredentialsSource,
        fetch: tokenFetch
      })
    ).resolves.toEqual({});
    expect(stored).toMatchObject({
      claudeAiOauth: { accessToken: 'sk-ant-oat01-livecb' }
    });
  });

  it('fails the browser login when the OAuth provider reports an error', async () => {
    const port = 4575;

    await expect(
      runClaudeBrowserLogin({
        ports: [port],
        openBrowser: (url) => {
          const state = new URL(url).searchParams.get('state');
          void fetch(`http://localhost:${port}/auth/callback?error=access_denied&state=${state}`);
        }
      })
    ).rejects.toThrow('OAuth sign-in failed: access_denied');
  });
});
