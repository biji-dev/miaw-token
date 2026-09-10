import type {
  AiGenerateRequest,
  AiGenerateResult,
  CredentialInfo,
  ModelInfo,
  ProviderId,
  ProviderInfo
} from '@miaw-token/ai';

export interface BrowserLoginStartResult {
  status: 'started' | 'already-running';
}

/** Error carrying the gateway's HTTP status with its message already extracted. */
export class GatewayError extends Error {
  constructor(
    readonly status: number,
    message: string
  ) {
    super(message);
    this.name = 'GatewayError';
  }
}

/** The gateway requires a key (AGGREGATOR_API_KEYS is configured) and none/invalid was sent. */
export class GatewayUnauthorizedError extends GatewayError {
  constructor() {
    super(401, 'A valid gateway key is required.');
    this.name = 'GatewayUnauthorizedError';
  }
}

export type GatewayFetch = (input: string, init: RequestInit) => Promise<Response>;

/**
 * Thin fetch wrapper for the gateway's unified API. The optional gateway key
 * is attached as a bearer token once set; 401 responses surface as
 * GatewayUnauthorizedError so the UI can prompt for the key.
 */
export class GatewayClient {
  apiKey: string | undefined;
  private readonly fetchLike: GatewayFetch;

  constructor(fetchLike: GatewayFetch = (input, init) => fetch(input, init)) {
    this.fetchLike = fetchLike;
  }

  listProviders(): Promise<ProviderInfo[]> {
    return this.request<{ providers: ProviderInfo[] }>('GET', '/v1/ai/providers').then(
      (body) => body.providers
    );
  }

  listModels(): Promise<ModelInfo[]> {
    return this.request<{ models: ModelInfo[] }>('GET', '/v1/ai/models').then((body) => body.models);
  }

  generate(request: AiGenerateRequest): Promise<AiGenerateResult> {
    return this.request<AiGenerateResult>('POST', '/v1/ai/generate', request);
  }

  listCredentials(): Promise<CredentialInfo[]> {
    return this.request<{ credentials: CredentialInfo[] }>('GET', '/v1/ai/credentials').then(
      (body) => body.credentials
    );
  }

  setCredential(provider: ProviderId, value: string): Promise<CredentialInfo> {
    return this.request<CredentialInfo>('PUT', `/v1/ai/credentials/${provider}`, {
      type: 'api-key',
      value
    });
  }

  deleteCredential(provider: ProviderId): Promise<void> {
    return this.request<void>('DELETE', `/v1/ai/credentials/${provider}`);
  }

  /**
   * Runs the full browser OAuth sign-in server-side (registered localhost
   * redirect; the gateway opens the browser tab). Poll listCredentials() to
   * detect completion.
   */
  startBrowserLogin(provider: ProviderId): Promise<BrowserLoginStartResult> {
    return this.request<BrowserLoginStartResult>(
      'POST',
      `/v1/ai/providers/${provider}/browser-login`,
      {}
    );
  }

  private async request<T>(method: string, path: string, body?: unknown): Promise<T> {
    const headers: Record<string, string> = {};
    if (body !== undefined) {
      headers['content-type'] = 'application/json';
    }
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }

    const response = await this.fetchLike(path, {
      method,
      headers,
      body: body === undefined ? undefined : JSON.stringify(body)
    });

    if (response.status === 401) {
      throw new GatewayUnauthorizedError();
    }
    if (!response.ok) {
      throw new GatewayError(response.status, await extractErrorMessage(response));
    }
    if (response.status === 204) {
      return undefined as T;
    }
    return (await response.json()) as T;
  }
}

async function extractErrorMessage(response: Response): Promise<string> {
  try {
    const body = (await response.json()) as { error?: { message?: string }; message?: string };
    const message = body?.error?.message ?? body?.message;
    if (typeof message === 'string' && message.length > 0) {
      return message;
    }
  } catch {
    // Not a JSON error envelope.
  }
  return `Request failed with HTTP ${response.status}.`;
}
