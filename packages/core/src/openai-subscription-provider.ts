import { createHash, randomBytes } from 'node:crypto';
import type {
  ProviderAdapter,
  ProviderChatCompletionRequest,
  ProviderCredential,
  ProviderResponseRequest,
  ProviderTextResult
} from './types.js';
import { formatCodexChatPrompt, formatCodexResponsePrompt } from './codex-provider.js';

export const OPENAI_SUBSCRIPTION_PROVIDER_ID = 'openai-subscription';
export const OPENAI_SUBSCRIPTION_CODEX_BASE_URL = 'https://chatgpt.com/backend-api/codex';
export const OPENAI_SUBSCRIPTION_AUTHORIZE_URL = 'https://auth.openai.com/oauth/authorize';
export const OPENAI_SUBSCRIPTION_TOKEN_URL = 'https://auth.openai.com/oauth/token';
export const OPENAI_SUBSCRIPTION_CLIENT_ID = 'app_EMoamEEZ73f0CkXaXp7hrann';
export const OPENAI_SUBSCRIPTION_ORIGINATOR = 'miaw_token';
export const OPENAI_SUBSCRIPTION_SCOPE =
  'openid profile email offline_access api.connectors.read api.connectors.invoke';

type FetchLike = typeof fetch;

export interface OpenAIChatGPTSubscriptionProviderOptions {
  baseUrl?: string;
  originator?: string;
  fetch?: FetchLike;
}

export interface OpenAISubscriptionCredentials {
  accessToken: string;
  refreshToken: string;
  expiresAtMs: number;
  accountId?: string;
  email?: string;
}

export interface OpenAISubscriptionTokenResponse {
  access_token: string;
  refresh_token: string;
  expires_in: number;
  id_token?: string;
  email?: string;
}

export class OpenAIChatGPTSubscriptionProvider implements ProviderAdapter {
  readonly id = OPENAI_SUBSCRIPTION_PROVIDER_ID;
  private readonly baseUrl: string;
  private readonly originator: string;
  private readonly fetchFn: FetchLike;

  constructor(options: OpenAIChatGPTSubscriptionProviderOptions = {}) {
    this.baseUrl = (options.baseUrl ?? OPENAI_SUBSCRIPTION_CODEX_BASE_URL).replace(/\/$/, '');
    this.originator = options.originator ?? OPENAI_SUBSCRIPTION_ORIGINATOR;
    this.fetchFn = options.fetch ?? fetch;
  }

  async chatCompletion(request: ProviderChatCompletionRequest): Promise<ProviderTextResult> {
    return this.responses({
      model: request.model,
      providerModel: request.providerModel,
      credential: request.credential,
      input: formatCodexChatPrompt(request.messages)
    });
  }

  async responses(request: ProviderResponseRequest): Promise<ProviderTextResult> {
    const credential = assertSubscriptionCredential(request.credential);
    const response = await this.fetchFn(`${this.baseUrl}/responses`, {
      method: 'POST',
      headers: createOpenAISubscriptionHeaders(credential, this.originator),
      body: JSON.stringify({
        model: request.providerModel,
        input: formatSubscriptionInput(request.input),
        store: false,
        stream: true
      })
    });

    if (!response.ok) {
      throw new Error(`ChatGPT subscription request failed (${response.status}): ${await response.text()}`);
    }

    return parseSubscriptionResponse(response, request.providerModel);
  }
}

export function createOpenAISubscriptionHeaders(
  credential: ProviderCredential,
  originator = OPENAI_SUBSCRIPTION_ORIGINATOR
): Record<string, string> {
  const headers: Record<string, string> = {
    authorization: `Bearer ${credential.value}`,
    accept: 'text/event-stream',
    'content-type': 'application/json',
    originator,
    'openai-beta': 'responses=experimental'
  };

  if (credential.metadata?.accountId) {
    headers['chatgpt-account-id'] = credential.metadata.accountId;
  }

  return headers;
}

export interface CreateOpenAISubscriptionLoginUrlOptions {
  redirectUri: string;
  codeChallenge: string;
  state: string;
  originator?: string;
}

export function createOpenAISubscriptionLoginUrl(options: CreateOpenAISubscriptionLoginUrlOptions): {
  url: URL;
} {
  const url = new URL(OPENAI_SUBSCRIPTION_AUTHORIZE_URL);
  url.searchParams.set('client_id', OPENAI_SUBSCRIPTION_CLIENT_ID);
  url.searchParams.set('redirect_uri', options.redirectUri);
  url.searchParams.set('scope', OPENAI_SUBSCRIPTION_SCOPE);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('code_challenge', options.codeChallenge);
  url.searchParams.set('code_challenge_method', 'S256');
  url.searchParams.set('id_token_add_organizations', 'true');
  url.searchParams.set('state', options.state);
  url.searchParams.set('codex_cli_simplified_flow', 'true');
  url.searchParams.set('originator', options.originator ?? OPENAI_SUBSCRIPTION_ORIGINATOR);
  return { url };
}

export interface ExchangeOpenAISubscriptionCodeOptions {
  code: string;
  codeVerifier: string;
  redirectUri: string;
  fetch?: FetchLike;
  now?: () => number;
}

export async function exchangeOpenAISubscriptionCode(
  options: ExchangeOpenAISubscriptionCodeOptions
): Promise<OpenAISubscriptionCredentials> {
  const fetchFn = options.fetch ?? fetch;
  const body = new URLSearchParams({
    grant_type: 'authorization_code',
    client_id: OPENAI_SUBSCRIPTION_CLIENT_ID,
    code: options.code,
    redirect_uri: options.redirectUri,
    code_verifier: options.codeVerifier
  });

  const response = await fetchFn(OPENAI_SUBSCRIPTION_TOKEN_URL, {
    method: 'POST',
    headers: {
      'content-type': 'application/x-www-form-urlencoded'
    },
    body
  });

  if (!response.ok) {
    throw new Error(`ChatGPT subscription token exchange failed (${response.status}): ${await response.text()}`);
  }

  return tokenResponseToCredentials((await response.json()) as OpenAISubscriptionTokenResponse, options.now);
}

export function tokenResponseToCredentials(
  tokens: OpenAISubscriptionTokenResponse,
  now: () => number = Date.now
): OpenAISubscriptionCredentials {
  const claims = extractOpenAISubscriptionClaims(tokens.id_token ?? tokens.access_token);
  return {
    accessToken: tokens.access_token,
    refreshToken: tokens.refresh_token,
    expiresAtMs: now() + tokens.expires_in * 1000,
    accountId: claims.accountId,
    email: claims.email ?? tokens.email
  };
}

export function extractOpenAISubscriptionClaims(jwt: string): { accountId?: string; email?: string } {
  const payload = jwt.split('.')[1];
  if (!payload) {
    return {};
  }

  try {
    const claims = JSON.parse(Buffer.from(payload, 'base64url').toString('utf8')) as Record<string, unknown>;
    const nestedAuth = claims['https://api.openai.com/auth'];
    const organizations = claims.organizations;
    const accountId =
      readString(claims.chatgpt_account_id) ??
      (isRecord(nestedAuth) ? readString(nestedAuth.chatgpt_account_id) : undefined) ??
      (Array.isArray(organizations) && isRecord(organizations[0]) ? readString(organizations[0].id) : undefined);

    return {
      accountId,
      email: readString(claims.email)
    };
  } catch {
    return {};
  }
}

export function createPkcePair(randomBytesFn: (size: number) => Buffer = randomBytes): {
  verifier: string;
  challenge: string;
} {
  const verifier = randomBytesFn(32).toString('base64url');
  const challenge = createHash('sha256').update(verifier).digest('base64url');
  return { verifier, challenge };
}

export function createOAuthState(randomBytesFn: (size: number) => Buffer = randomBytes): string {
  return randomBytesFn(16).toString('hex');
}

function assertSubscriptionCredential(credential: ProviderCredential | undefined): ProviderCredential {
  if (credential?.type === 'oauth' && credential.value) {
    return credential;
  }

  throw new Error(
    'ChatGPT subscription credentials are missing. Run `npm run auth:openai-subscription` before using this provider.'
  );
}

function formatSubscriptionInput(input: ProviderResponseRequest['input']): string {
  return typeof input === 'string' ? input : formatCodexResponsePrompt(input);
}

async function parseSubscriptionResponse(response: Response, fallbackModel: string): Promise<ProviderTextResult> {
  const contentType = response.headers.get('content-type') ?? '';
  if (!contentType.includes('text/event-stream')) {
    const data = (await response.json()) as {
      id?: string;
      model?: string;
      output_text?: string;
    };
    return {
      id: data.id ?? `resp_${crypto.randomUUID()}`,
      model: data.model ?? fallbackModel,
      content: data.output_text ?? ''
    };
  }

  const text = await response.text();
  let id: string | undefined;
  let model: string | undefined;
  let content = '';
  let completedText: string | undefined;

  for (const event of parseSseEvents(text)) {
    if (event.data === '[DONE]') {
      continue;
    }

    const data = safeJson(event.data);
    if (!isRecord(data)) {
      continue;
    }

    if (event.event === 'response.output_text.delta' && typeof data.delta === 'string') {
      content += data.delta;
      continue;
    }

    if (event.event === 'response.completed' && isRecord(data.response)) {
      id = readString(data.response.id) ?? id;
      model = readString(data.response.model) ?? model;
      completedText = readString(data.response.output_text) ?? completedText;
    }

    if (event.event === 'error' || isRecord(data.error)) {
      throw new Error(`ChatGPT subscription stream error: ${JSON.stringify(data.error ?? data)}`);
    }
  }

  return {
    id: id ?? `resp_${crypto.randomUUID()}`,
    model: model ?? fallbackModel,
    content: completedText ?? content
  };
}

function parseSseEvents(text: string): Array<{ event?: string; data: string }> {
  return text
    .split(/\r?\n\r?\n/)
    .map((chunk): { event?: string; data: string } | undefined => {
      let event: string | undefined;
      const data: string[] = [];

      for (const line of chunk.split(/\r?\n/)) {
        if (line.startsWith('event:')) {
          event = line.slice('event:'.length).trim();
        } else if (line.startsWith('data:')) {
          data.push(line.slice('data:'.length).trimStart());
        }
      }

      if (!data.length) {
        return undefined;
      }

      return event ? { event, data: data.join('\n') } : { data: data.join('\n') };
    })
    .filter((event): event is { event?: string; data: string } => Boolean(event));
}

function safeJson(value: string): unknown {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}

function readString(value: unknown): string | undefined {
  return typeof value === 'string' && value.length > 0 ? value : undefined;
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null;
}
