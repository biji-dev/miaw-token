import type { FetchLike } from './openai-subscription-provider.js';
import type { ClaudeCodeOAuthCredentials } from './credentials.js';

export const CLAUDE_OAUTH_AUTHORIZE_URL = 'https://console.anthropic.com/v1/oauth/authorize';
export const CLAUDE_OAUTH_TOKEN_URL = 'https://console.anthropic.com/v1/oauth/token';
// Anthropic registers no OAuth clients for third parties; miaw-token signs in
// with Claude Code's public PKCE client, the same client whose token endpoint
// the refresh path already uses.
export const CLAUDE_OAUTH_CLIENT_ID = '9d1c250a-e61b-44d9-88ed-5944d1962f5e';
export const CLAUDE_OAUTH_SCOPE = 'oauth user:profile user:email';

export interface ClaudeOAuthTokenResponse {
  access_token: string;
  refresh_token?: string;
  expires_in: number;
}

export interface CreateClaudeOAuthLoginUrlOptions {
  redirectUri: string;
  codeChallenge: string;
  state: string;
}

export function createClaudeOAuthLoginUrl(options: CreateClaudeOAuthLoginUrlOptions): {
  url: URL;
} {
  const url = new URL(CLAUDE_OAUTH_AUTHORIZE_URL);
  url.searchParams.set('client_id', CLAUDE_OAUTH_CLIENT_ID);
  url.searchParams.set('redirect_uri', options.redirectUri);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('scope', CLAUDE_OAUTH_SCOPE);
  url.searchParams.set('code_challenge', options.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('state', options.state);
  return { url };
}

export interface ExchangeClaudeOAuthCodeOptions {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetch?: FetchLike;
  now?: () => number;
}

export async function exchangeClaudeOAuthCode(
  options: ExchangeClaudeOAuthCodeOptions
): Promise<ClaudeCodeOAuthCredentials> {
  const fetchFn = options.fetch ?? fetch;
  const now = options.now ?? Date.now;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: CLAUDE_OAUTH_CLIENT_ID,
    code: options.code,
    redirect_uri: options.redirectUri,
    code_verifier: options.codeVerifier
  });

  const response = await fetchFn(CLAUDE_OAUTH_TOKEN_URL, {
    method: 'POST',
    headers: { 'content-type': 'application/x-www-form-urlencoded' },
    body,
    signal: AbortSignal.timeout(15_000)
  });

  if (!response.ok) {
    throw new Error(`Claude OAuth token exchange failed (${response.status}): ${await response.text()}`);
  }

  const tokens = (await response.json()) as ClaudeOAuthTokenResponse;
  if (!tokens.access_token) {
    throw new Error('Claude OAuth token exchange returned no access token.');
  }

  return claudeOAuthTokenResponseToCredentials(tokens, now);
}

export function claudeOAuthTokenResponseToCredentials(
  tokens: ClaudeOAuthTokenResponse,
  now: () => number = Date.now
): ClaudeCodeOAuthCredentials {
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAt: now() + tokens.expires_in * 1000
  };
}
