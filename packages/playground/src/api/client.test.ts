import { describe, expect, it } from 'vitest';
import { GatewayClient, GatewayError, GatewayUnauthorizedError } from './client';

function jsonResponse(status: number, body: unknown): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { 'content-type': 'application/json' }
  });
}

describe('GatewayClient error classification', () => {
  it('treats a gateway auth rejection (invalid_api_key) as unauthorized', async () => {
    const client = new GatewayClient(async () =>
      jsonResponse(401, {
        error: { message: 'Missing or invalid gateway API key', code: 'invalid_api_key' }
      })
    );

    await expect(client.listProviders()).rejects.toBeInstanceOf(GatewayUnauthorizedError);
  });

  it('preserves provider credential errors that also answer 401', async () => {
    const client = new GatewayClient(async () =>
      jsonResponse(401, {
        error: {
          message: 'Z.AI Coding Plan credentials are missing. Set ZAI_SUBSCRIPTION_API_KEY.',
          code: 'missing_provider_credentials'
        }
      })
    );

    const failure = await client.listProviders().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(GatewayError);
    expect(failure).not.toBeInstanceOf(GatewayUnauthorizedError);
    expect((failure as GatewayError).message).toContain('ZAI_SUBSCRIPTION_API_KEY');
  });

  it('passes other statuses through with the server message', async () => {
    const client = new GatewayClient(async () =>
      jsonResponse(503, { error: { message: 'Provider unavailable.', code: 'provider_unavailable' } })
    );

    await expect(client.listModels()).rejects.toThrow('Provider unavailable.');
  });
});
