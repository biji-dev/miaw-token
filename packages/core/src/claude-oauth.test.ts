import { describe, expect, it, vi } from 'vitest';
import {
  CLAUDE_OAUTH_AUTHORIZE_URL,
  CLAUDE_OAUTH_CLIENT_ID,
  CLAUDE_OAUTH_SCOPE,
  claudeOAuthTokenResponseToCredentials,
  createClaudeOAuthLoginUrl,
  exchangeClaudeOAuthCode
} from './claude-oauth.js';

describe('createClaudeOAuthLoginUrl', () => {
  it('builds a PKCE authorization URL for the Claude Code OAuth client', () => {
    const { url } = createClaudeOAuthLoginUrl({
      redirectUri: 'http://localhost:1459/auth/callback',
      codeChallenge: 'challenge-123',
      state: 'state-abc'
    });

    expect(url.origin + url.pathname).toBe(CLAUDE_OAUTH_AUTHORIZE_URL);
    expect(url.searchParams.get('client_id')).toBe(CLAUDE_OAUTH_CLIENT_ID);
    expect(url.searchParams.get('redirect_uri')).toBe('http://localhost:1459/auth/callback');
    expect(url.searchParams.get('response_type')).toBe('code');
    expect(url.searchParams.get('scope')).toBe(CLAUDE_OAUTH_SCOPE);
    expect(url.searchParams.get('code_challenge')).toBe('challenge-123');
    expect(url.searchParams.get('code_challenge_method')).toBe('S256');
    expect(url.searchParams.get('state')).toBe('state-abc');
  });
});

describe('exchangeClaudeOAuthCode', () => {
  it('exchanges the authorization code for claudeAiOauth credentials', async () => {
    const fetch = vi.fn(async () =>
      new Response(
        JSON.stringify({
          access_token: 'sk-ant-oat01-new',
          refresh_token: 'sk-ant-ort01-new',
          expires_in: 28800
        }),
        { status: 200, headers: { 'content-type': 'application/json' } }
      )
    );

    await expect(
      exchangeClaudeOAuthCode({
        code: 'auth-code',
        codeVerifier: 'verifier',
        redirectUri: 'http://localhost:1459/auth/callback',
        fetch,
        now: () => 1_700_000_000_000
      })
    ).resolves.toEqual({
      accessToken: 'sk-ant-oat01-new',
      refreshToken: 'sk-ant-ort01-new',
      expiresAt: 1_700_028_800_000
    });

    expect(fetch).toHaveBeenCalledTimes(1);
    const [url, init] = fetch.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://console.anthropic.com/v1/oauth/token');
    expect(init.method).toBe('POST');
    const body = new URLSearchParams(String(init.body));
    expect(body.get('grant_type')).toBe('authorization_code');
    expect(body.get('client_id')).toBe(CLAUDE_OAUTH_CLIENT_ID);
    expect(body.get('code')).toBe('auth-code');
    expect(body.get('redirect_uri')).toBe('http://localhost:1459/auth/callback');
    expect(body.get('code_verifier')).toBe('verifier');
  });

  it('keeps a missing refresh token optional', async () => {
    const fetch = vi.fn(async () =>
      new Response(JSON.stringify({ access_token: 'sk-ant-oat01-new', expires_in: 3600 }), {
        status: 200,
        headers: { 'content-type': 'application/json' }
      })
    );

    await expect(
      exchangeClaudeOAuthCode({
        code: 'auth-code',
        codeVerifier: 'verifier',
        redirectUri: 'http://localhost:1459/auth/callback',
        fetch
      })
    ).resolves.toEqual({
      accessToken: 'sk-ant-oat01-new',
      refreshToken: undefined,
      expiresAt: expect.any(Number)
    });
  });

  it('throws when the token exchange is rejected', async () => {
    const fetch = vi.fn(async () => new Response('invalid_grant', { status: 400 }));

    await expect(
      exchangeClaudeOAuthCode({
        code: 'auth-code',
        codeVerifier: 'verifier',
        redirectUri: 'http://localhost:1459/auth/callback',
        fetch
      })
    ).rejects.toThrow('Claude OAuth token exchange failed (400)');
  });

  it('throws when the response has no access token', async () => {
    const fetch = vi.fn(
      async () => new Response(JSON.stringify({ expires_in: 3600 }), { status: 200 })
    );

    await expect(
      exchangeClaudeOAuthCode({
        code: 'auth-code',
        codeVerifier: 'verifier',
        redirectUri: 'http://localhost:1459/auth/callback',
        fetch
      })
    ).rejects.toThrow('no access token');
  });
});

describe('claudeOAuthTokenResponseToCredentials', () => {
  it('converts seconds to a millisecond expiresAt', () => {
    expect(
      claudeOAuthTokenResponseToCredentials(
        { access_token: 'token', refresh_token: 'refresh', expires_in: 60 },
        () => 1_000_000
      )
    ).toEqual({
      accessToken: 'token',
      refreshToken: 'refresh',
      expiresAt: 1_060_000
    });
  });
});
