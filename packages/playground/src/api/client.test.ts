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

  it('setProviderEnabled PUTs the override and clearProviderEnabled DELETEs it', async () => {
    const calls: { method: string; path: string; body?: unknown }[] = [];
    const client = new GatewayClient(async (input, init) => {
      calls.push({ method: init.method ?? 'GET', path: input, body: init.body && JSON.parse(String(init.body)) });
      return new Response(null, { status: 204 });
    });

    await client.setProviderEnabled('deepseek', false);
    await client.clearProviderEnabled('deepseek');

    expect(calls).toEqual([
      { method: 'PUT', path: '/v1/ai/providers/deepseek/enabled', body: { enabled: false } },
      { method: 'DELETE', path: '/v1/ai/providers/deepseek/enabled' }
    ]);
  });

  it('streamGenerate consumes unified SSE and reports cumulative deltas', async () => {
    const sse =
      'data: {"type":"delta","text":"Hel"}\n\n' +
      'data: {"type":"delta","text":"lo!"}\n\n' +
      'data: {"type":"done","usage":{"inputTokens":12,"outputTokens":3},"finishReason":"stop"}\n\n' +
      'data: [DONE]\n\n';
    const deltas: string[] = [];
    const client = new GatewayClient(async () =>
      new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    const result = await client.streamGenerate({ model: 'zai/glm-test', prompt: 'hi' }, (content) =>
      deltas.push(content)
    );

    expect(deltas).toEqual(['Hel', 'Hello!']);
    expect(result.content).toBe('Hello!');
    expect(result.usage).toEqual({ inputTokens: 12, outputTokens: 3 });
    expect(result.finishReason).toBe('stop');
  });

  it('streamGenerate surfaces in-band stream errors', async () => {
    const sse =
      'data: {"type":"delta","text":"par"}\n\n' +
      'data: {"type":"error","message":"upstream connection reset"}\n\n' +
      'data: [DONE]\n\n';
    const client = new GatewayClient(async () =>
      new Response(sse, { status: 200, headers: { 'content-type': 'text/event-stream' } })
    );

    await expect(
      client.streamGenerate({ model: 'zai/glm-test', prompt: 'hi' }, () => undefined)
    ).rejects.toThrow('upstream connection reset');
  });
});
