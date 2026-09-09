import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import {
  FileClaudeOAuthCredentialSource,
  FileOpenAISubscriptionCredentialSource,
  createClaudeOAuthLoginUrl,
  createOAuthState,
  createOpenAISubscriptionLoginUrl,
  createPkcePair,
  exchangeClaudeOAuthCode,
  exchangeOpenAISubscriptionCode,
  resolveClaudeOAuthCredentialsPath,
  resolveOpenAISubscriptionCredentialsPath,
  type ClaudeCodeCredentialSource,
  type ClaudeCodeOAuthCredentials,
  type FetchLike,
  type OpenAISubscriptionCredentialSource,
  type OpenAISubscriptionCredentials
} from '@miaw-token/core';

const DEFAULT_CALLBACK_HOST = 'localhost';
const DEFAULT_CALLBACK_PORTS = [1455, 1457];
const CLAUDE_CALLBACK_PORTS = [1459, 1461];
const CALLBACK_PATH = '/auth/callback';

/**
 * An OAuth login that has been started but not yet completed by the
 * authorization code callback.
 */
export interface PendingLogin {
  provider: string;
  loginUrl: string;
  redirectUri: string;
  state: string;
  verifier: string;
}

export function startOpenAISubscriptionLogin(options: {
  redirectUri: string;
}): PendingLogin {
  const pkce = createPkcePair();
  const state = createOAuthState();
  const login = createOpenAISubscriptionLoginUrl({
    redirectUri: options.redirectUri,
    codeChallenge: pkce.challenge,
    state
  });

  return {
    provider: 'openai-subscription',
    loginUrl: login.url.toString(),
    redirectUri: options.redirectUri,
    state,
    verifier: pkce.verifier
  };
}

export async function completeOpenAISubscriptionLogin(
  pending: PendingLogin,
  callback: { code: string; state?: string },
  options: {
    credentialsSource?: OpenAISubscriptionCredentialSource;
    fetch?: FetchLike;
    env?: NodeJS.ProcessEnv;
  } = {}
): Promise<OpenAISubscriptionCredentials> {
  if (callback.state !== pending.state) {
    throw new Error('OAuth state mismatch. Please start the sign-in again.');
  }

  const credentials = await exchangeOpenAISubscriptionCode({
    code: callback.code,
    codeVerifier: pending.verifier,
    redirectUri: pending.redirectUri,
    fetch: options.fetch
  });

  const source =
    options.credentialsSource ??
    new FileOpenAISubscriptionCredentialSource(
      resolveOpenAISubscriptionCredentialsPath(options.env ?? process.env)
    );
  await source.write(credentials);
  return credentials;
}

export function startClaudeLogin(options: { redirectUri: string }): PendingLogin {
  const pkce = createPkcePair();
  const state = createOAuthState();
  const login = createClaudeOAuthLoginUrl({
    redirectUri: options.redirectUri,
    codeChallenge: pkce.challenge,
    state
  });

  return {
    provider: 'anthropic',
    loginUrl: login.url.toString(),
    redirectUri: options.redirectUri,
    state,
    verifier: pkce.verifier
  };
}

export async function completeClaudeLogin(
  pending: PendingLogin,
  callback: { code: string; state?: string },
  options: {
    credentialsSource?: ClaudeCodeCredentialSource;
    fetch?: FetchLike;
    env?: NodeJS.ProcessEnv;
  } = {}
): Promise<ClaudeCodeOAuthCredentials> {
  if (callback.state !== pending.state) {
    throw new Error('OAuth state mismatch. Please start the sign-in again.');
  }

  const credentials = await exchangeClaudeOAuthCode({
    code: callback.code,
    codeVerifier: pending.verifier,
    redirectUri: pending.redirectUri,
    fetch: options.fetch
  });

  const source =
    options.credentialsSource ??
    new FileClaudeOAuthCredentialSource(
      resolveClaudeOAuthCredentialsPath(options.env ?? process.env)
    );
  await source.write({ claudeAiOauth: credentials });
  return credentials;
}

export interface BrowserLoginOptions {
  /** Localhost ports for the callback server, tried in order. */
  ports?: number[];
  /** Called with progress messages; defaults to no-op. */
  onStatus?: (message: string) => void;
  /** Opens the login URL in a browser; override for tests. */
  openBrowser?: (url: string) => void;
  credentialsSource?: OpenAISubscriptionCredentialSource;
  claudeCredentialsSource?: ClaudeCodeCredentialSource;
  fetch?: FetchLike;
}

export interface BrowserLoginResult {
  credentialsPath?: string;
  email?: string;
}

/**
 * Runs the full browser OAuth flow with a temporary localhost callback
 * server. Generalizes the `npm run auth:openai-subscription` CLI so library
 * embedders can trigger the same sign-in programmatically.
 */
export async function runOpenAISubscriptionBrowserLogin(
  options: BrowserLoginOptions = {}
): Promise<BrowserLoginResult> {
  const callback = await startCallbackServer(options.ports ?? DEFAULT_CALLBACK_PORTS);
  try {
    const pending = startOpenAISubscriptionLogin({ redirectUri: callback.redirectUri });
    options.onStatus?.(`Opening OpenAI sign-in in your browser...`);
    options.onStatus?.(`Callback server listening at ${callback.redirectUri}`);
    (options.openBrowser ?? openUrlInBrowser)(pending.loginUrl);

    const result = await callback.waitForCallback;
    const credentials = await completeOpenAISubscriptionLogin(pending, result, {
      credentialsSource: options.credentialsSource,
      fetch: options.fetch
    });

    return { email: credentials.email };
  } finally {
    await callback.close();
  }
}

/**
 * Runs the full Claude OAuth browser flow with a temporary localhost callback
 * server. Credentials are stored in miaw-token's own claude-oauth store, so
 * Claude Code's own keychain entry is left untouched.
 */
export async function runClaudeBrowserLogin(
  options: BrowserLoginOptions = {}
): Promise<BrowserLoginResult> {
  const callback = await startCallbackServer(options.ports ?? CLAUDE_CALLBACK_PORTS);
  try {
    const pending = startClaudeLogin({ redirectUri: callback.redirectUri });
    options.onStatus?.(`Opening Anthropic sign-in in your browser...`);
    options.onStatus?.(`Callback server listening at ${callback.redirectUri}`);
    (options.openBrowser ?? openUrlInBrowser)(pending.loginUrl);

    const result = await callback.waitForCallback;
    await completeClaudeLogin(pending, result, {
      credentialsSource: options.claudeCredentialsSource,
      fetch: options.fetch
    });

    return {};
  } finally {
    await callback.close();
  }
}

interface CallbackResult {
  code: string;
  state?: string;
}

async function startCallbackServer(ports: number[]): Promise<{
  redirectUri: string;
  waitForCallback: Promise<CallbackResult>;
  close(): Promise<void>;
}> {
  let resolveCallback!: (result: CallbackResult) => void;
  let rejectCallback!: (error: Error) => void;
  const waitForCallback = new Promise<CallbackResult>((resolve, reject) => {
    resolveCallback = resolve;
    rejectCallback = reject;
  });

  for (const port of ports) {
    const server = createServer((request, response) => {
      handleCallbackRequest(request, response, resolveCallback, rejectCallback);
    });
    const listening = await tryListen(server, port);
    if (!listening) {
      continue;
    }

    return {
      redirectUri: `http://${DEFAULT_CALLBACK_HOST}:${port}${CALLBACK_PATH}`,
      waitForCallback,
      close: () =>
        new Promise((resolve, reject) => {
          server.close((error) => (error ? reject(error) : resolve()));
        })
    };
  }

  throw new Error(`Could not listen on localhost ports ${ports.join(', ')}.`);
}

function handleCallbackRequest(
  request: IncomingMessage,
  response: ServerResponse,
  resolveCallback: (result: CallbackResult) => void,
  rejectCallback: (error: Error) => void
) {
  const url = new URL(request.url ?? '/', `http://${DEFAULT_CALLBACK_HOST}`);
  if (url.pathname !== CALLBACK_PATH) {
    response.writeHead(404).end('Not found');
    return;
  }

  const error = url.searchParams.get('error');
  if (error) {
    response.writeHead(400, { 'content-type': 'text/plain' }).end('Sign-in failed. You can close this tab.');
    rejectCallback(new Error(`OAuth sign-in failed: ${error}`));
    return;
  }

  const code = url.searchParams.get('code');
  if (!code) {
    response.writeHead(400, { 'content-type': 'text/plain' }).end('Missing code. You can close this tab.');
    rejectCallback(new Error('OpenAI sign-in callback did not include an authorization code.'));
    return;
  }

  response
    .writeHead(200, { 'content-type': 'text/plain' })
    .end('Miaw Token sign-in complete. You can close this tab.');
  resolveCallback({
    code,
    state: url.searchParams.get('state') ?? undefined
  });
}

function tryListen(server: ReturnType<typeof createServer>, port: number): Promise<boolean> {
  return new Promise((resolve, reject) => {
    const onError = (error: NodeJS.ErrnoException) => {
      server.off('listening', onListening);
      if (error.code === 'EADDRINUSE') {
        resolve(false);
        return;
      }
      reject(error);
    };
    const onListening = () => {
      server.off('error', onError);
      resolve(true);
    };
    server.once('error', onError);
    server.once('listening', onListening);
    server.listen(port, DEFAULT_CALLBACK_HOST);
  });
}

export function openUrlInBrowser(url: string): void {
  const command =
    process.platform === 'darwin' ? 'open' : process.platform === 'win32' ? 'cmd' : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, { stdio: 'ignore', detached: true });
  child.unref();
}
