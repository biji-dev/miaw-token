import { createServer, type IncomingMessage, type ServerResponse } from 'node:http';
import { spawn } from 'node:child_process';
import {
  FileOpenAISubscriptionCredentialSource,
  createOAuthState,
  createOpenAISubscriptionLoginUrl,
  createPkcePair,
  exchangeOpenAISubscriptionCode,
  resolveOpenAISubscriptionCredentialsPath
} from '@miaw-token/core';
import { loadEnv } from './env.js';

const CALLBACK_HOST = 'localhost';
const CALLBACK_PORT = 1455;
const CALLBACK_FALLBACK_PORT = 1457;
const CALLBACK_PATH = '/auth/callback';

loadEnv();

const credentialsPath = resolveOpenAISubscriptionCredentialsPath(process.env);
const callback = await startCallbackServer([CALLBACK_PORT, CALLBACK_FALLBACK_PORT]);
const pkce = createPkcePair();
const state = createOAuthState();
const login = createOpenAISubscriptionLoginUrl({
  redirectUri: callback.redirectUri,
  codeChallenge: pkce.challenge,
  state
});

console.log('Opening OpenAI sign-in in your browser...');
console.log(`Callback server listening at ${callback.redirectUri}`);
openBrowser(login.url.toString());

try {
  const result = await callback.waitForCallback;
  if (result.state !== state) {
    throw new Error('OAuth state mismatch. Please try signing in again.');
  }

  const credentials = await exchangeOpenAISubscriptionCode({
    code: result.code,
    codeVerifier: pkce.verifier,
    redirectUri: callback.redirectUri
  });
  await new FileOpenAISubscriptionCredentialSource(credentialsPath).write(credentials);

  const label = credentials.email ? ` as ${credentials.email}` : '';
  console.log(`Signed in${label}.`);
  console.log(`Credentials saved to ${credentialsPath}`);
  console.log('No access or refresh tokens were printed.');
} finally {
  await callback.close();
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
      redirectUri: `http://${CALLBACK_HOST}:${port}${CALLBACK_PATH}`,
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
  const url = new URL(request.url ?? '/', `http://${CALLBACK_HOST}`);
  if (url.pathname !== CALLBACK_PATH) {
    response.writeHead(404).end('Not found');
    return;
  }

  const error = url.searchParams.get('error');
  if (error) {
    response.writeHead(400, { 'content-type': 'text/plain' }).end('Sign-in failed. You can close this tab.');
    rejectCallback(new Error(`OpenAI sign-in failed: ${error}`));
    return;
  }

  const code = url.searchParams.get('code');
  if (!code) {
    response.writeHead(400, { 'content-type': 'text/plain' }).end('Missing code. You can close this tab.');
    rejectCallback(new Error('OpenAI sign-in callback did not include an authorization code.'));
    return;
  }

  response.writeHead(200, { 'content-type': 'text/plain' }).end('Miaw Token sign-in complete. You can close this tab.');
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
    server.listen(port, CALLBACK_HOST);
  });
}

function openBrowser(url: string) {
  const command =
    process.platform === 'darwin'
      ? 'open'
      : process.platform === 'win32'
        ? 'cmd'
        : 'xdg-open';
  const args = process.platform === 'win32' ? ['/c', 'start', '', url] : [url];
  const child = spawn(command, args, {
    stdio: 'ignore',
    detached: true
  });
  child.unref();
}
