import type {
  AiGenerateRequest,
  AiGenerateResult,
  AiUsage,
  CredentialInfo,
  ModelInfo,
  ProviderId,
  ProviderInfo
} from '@miaw-token/ai';

export interface CredentialsPersistence {
  persistent: boolean;
  databasePath?: string;
}

export interface CredentialsReport {
  credentials: CredentialInfo[];
  persistence: CredentialsPersistence;
}

export interface BrowserLoginStartResult {
  status: 'started' | 'already-running';
  /** Present when the server cannot open a browser — open this URL client-side. */
  loginUrl?: string;
}

/** Per-key credit/usage snapshot (OpenRouter's GET /api/v1/key via the gateway). */
export interface ProviderKeyStatus {
  label?: string;
  usage: number;
  limit?: number;
  isFreeTier?: boolean;
  /**
   * Ready-to-render status line for surfaces whose usage is not dollar
   * credits (MiniMax Token Plan quota windows) — mirrors core's field.
   */
  detail?: string;
}

/**
 * Error carrying the gateway's HTTP status with its message already extracted.
 * A 401 here may be a provider-side auth failure (e.g. missing Z.AI key) —
 * only `invalid_api_key` means the gateway key itself is missing/invalid.
 */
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

  /**
   * Streaming generation against /v1/ai/generate with stream:true. Consumes
   * the unified SSE framing (delta/done/error events, [DONE] terminator) and
   * reports cumulative content as it arrives. Pre-flight failures arrive as
   * regular JSON errors and are classified exactly like request().
   */
  async streamGenerate(
    request: AiGenerateRequest,
    onDelta: (content: string) => void
  ): Promise<AiGenerateResult> {
    const headers: Record<string, string> = { 'content-type': 'application/json' };
    if (this.apiKey) {
      headers.authorization = `Bearer ${this.apiKey}`;
    }
    const response = await this.fetchLike('/v1/ai/generate', {
      method: 'POST',
      headers,
      body: JSON.stringify({ ...request, stream: true })
    });

    if (!response.ok) {
      const details = await extractErrorDetails(response);
      if (response.status === 401 && details.code === 'invalid_api_key') {
        throw new GatewayUnauthorizedError();
      }
      throw new GatewayError(response.status, details.message);
    }

    const reader = await response.body?.getReader();
    if (!reader) {
      throw new GatewayError(500, 'Streaming is not supported in this environment.');
    }

    const decoder = new TextDecoder();
    let buffer = '';
    let content = '';
    let usage: AiUsage | undefined;
    let finishReason: AiGenerateResult['finishReason'] = null;

    const handleLine = (line: string) => {
      const trimmed = line.trim();
      if (!trimmed.startsWith('data:')) {
        return;
      }
      const payload = trimmed.slice(5).trim();
      if (payload === '[DONE]' || payload.length === 0) {
        return;
      }
      const event = JSON.parse(payload) as
        | { type: 'delta'; text: string }
        | { type: 'done'; usage?: AiUsage; finishReason?: AiGenerateResult['finishReason'] }
        | { type: 'error'; message: string };
      if (event.type === 'delta') {
        content += event.text;
        onDelta(content);
      } else if (event.type === 'done') {
        usage = event.usage;
        finishReason = event.finishReason ?? null;
      } else {
        throw new GatewayError(500, event.message);
      }
    };

    for (;;) {
      const { done, value } = await reader.read();
      if (done) {
        break;
      }
      buffer += decoder.decode(value, { stream: true });
      let separator = buffer.indexOf('\n\n');
      while (separator !== -1) {
        for (const line of buffer.slice(0, separator).split('\n')) {
          handleLine(line);
        }
        buffer = buffer.slice(separator + 2);
        separator = buffer.indexOf('\n\n');
      }
    }

    return {
      id: '',
      object: 'ai.generation',
      created: Math.floor(Date.now() / 1000),
      model: request.model,
      provider: request.provider ?? (request.model.split('/')[0] as AiGenerateResult['provider']),
      content,
      usage,
      finishReason
    };
  }

  listCredentials(): Promise<CredentialsReport> {
    return this.request<CredentialsReport>('GET', '/v1/ai/credentials');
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

  /** Sets a runtime enable/disable override (no gateway restart needed). */
  setProviderEnabled(provider: ProviderId, enabled: boolean): Promise<void> {
    return this.request<void>('PUT', `/v1/ai/providers/${provider}/enabled`, { enabled });
  }

  /** Clears a provider's runtime override, returning it to the env default. */
  clearProviderEnabled(provider: ProviderId): Promise<void> {
    return this.request<void>('DELETE', `/v1/ai/providers/${provider}/enabled`);
  }

  /**
   * Per-key credit/usage for providers that expose one (currently OpenRouter).
   * Unsupported providers answer 501, which surfaces as a GatewayError.
   */
  getKeyStatus(provider: ProviderId): Promise<{ provider: string; keyStatus: ProviderKeyStatus }> {
    return this.request<{ provider: string; keyStatus: ProviderKeyStatus }>(
      'GET',
      `/v1/ai/providers/${provider}/key-status`
    );
  }

  /**
   * Starts the full browser OAuth sign-in. The flow uses the OAuth client's
   * registered localhost redirect; the tab opens from this page (reliable even
   * when the gateway process cannot launch a browser). Poll listCredentials()
   * to detect completion.
   */
  startBrowserLogin(provider: ProviderId): Promise<BrowserLoginStartResult> {
    return this.request<BrowserLoginStartResult>(
      'POST',
      `/v1/ai/providers/${provider}/browser-login`,
      { open: false }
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
      const details = await extractErrorDetails(response);
      // The gateway's own auth failures carry invalid_api_key; provider
      // credential problems also answer 401 with their own actionable message.
      if (details.code === 'invalid_api_key') {
        throw new GatewayUnauthorizedError();
      }
      throw new GatewayError(401, details.message);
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

async function extractErrorDetails(response: Response): Promise<{ message: string; code?: string }> {
  try {
    const body = (await response.json()) as {
      error?: { message?: string; code?: string };
      message?: string;
      code?: string;
    };
    const message = body?.error?.message ?? body?.message;
    return {
      message:
        typeof message === 'string' && message.length > 0
          ? message
          : `Request failed with HTTP ${response.status}.`,
      code: body?.error?.code ?? body?.code
    };
  } catch {
    // Not a JSON error envelope.
    return { message: `Request failed with HTTP ${response.status}.` };
  }
}

async function extractErrorMessage(response: Response): Promise<string> {
  return (await extractErrorDetails(response)).message;
}
