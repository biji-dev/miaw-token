import { describe, expect, it } from 'vitest';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import type { CredentialStore } from '@miaw-token/core';
import { buildServer as buildServerBase } from './index.js';

// See server.test.ts: the default fallback store reads the host env and the
// macOS Keychain — offline tests must stay hermetic.
const hermeticFallbackStore: CredentialStore = {
  async getCredential() {
    return undefined;
  }
};

function buildServer(options: Parameters<typeof buildServerBase>[0] = {}) {
  return buildServerBase({
    fallbackCredentialStore: hermeticFallbackStore,
    ...options
  });
}

async function tempStatePath(): Promise<string> {
  return join(await mkdtemp(join(tmpdir(), 'miaw-enabled-routes-')), 'provider-state.json');
}

const authHeaders = { authorization: 'Bearer local-key' };

async function firstOpenAiModelId(app: ReturnType<typeof buildServer>): Promise<string> {
  const response = await app.inject({ method: 'GET', url: '/v1/models', headers: authHeaders });
  const body = JSON.parse(response.body) as { data: Array<{ id: string; owned_by: string }> };
  const model = body.data.find((entry) => entry.owned_by === 'openai');
  if (!model) {
    throw new Error('no openai model registered in the default gateway');
  }
  return model.id;
}

describe('PUT/DELETE /v1/ai/providers/:provider/enabled', () => {
  it('requires gateway auth like its sibling routes', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'PUT',
      url: '/v1/ai/providers/openai/enabled',
      payload: { enabled: false }
    });

    expect(response.statusCode).toBe(401);
  });

  it('answers 404 for unknown providers and 400 for a malformed body', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const unknown = await app.inject({
      method: 'PUT',
      url: '/v1/ai/providers/not-a-provider/enabled',
      headers: authHeaders,
      payload: { enabled: false }
    });
    expect(unknown.statusCode).toBe(404);
    expect(JSON.parse(unknown.body).error.code).toBe('provider_not_found');

    const malformed = await app.inject({
      method: 'PUT',
      url: '/v1/ai/providers/openai/enabled',
      headers: authHeaders,
      payload: { enabled: 'yes' }
    });
    expect(malformed.statusCode).toBe(400);
  });

  it('disables without a restart: provider flags, models disappear, dispatch answers 409 provider_disabled', async () => {
    const path = await tempStatePath();
    const app = buildServer({ gatewayApiKeys: ['local-key'], providerStatePath: path });
    const modelId = await firstOpenAiModelId(app);

    const put = await app.inject({
      method: 'PUT',
      url: '/v1/ai/providers/openai/enabled',
      headers: authHeaders,
      payload: { enabled: false }
    });
    expect(put.statusCode).toBe(204);

    const providers = JSON.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/ai/providers', headers: authHeaders })
      ).body
    ).providers as Array<{ id: string; enabled: boolean; enabledOverridden?: boolean }>;
    const openai = providers.find((provider) => provider.id === 'openai');
    expect(openai).toMatchObject({ enabled: false, enabledOverridden: true });

    const models = JSON.parse(
      (await app.inject({ method: 'GET', url: '/v1/models', headers: authHeaders })).body
    ).data as Array<{ id: string; owned_by: string }>;
    expect(models.some((model) => model.owned_by === 'openai')).toBe(false);

    const dispatch = await app.inject({
      method: 'POST',
      url: '/v1/chat/completions',
      headers: authHeaders,
      payload: { model: modelId, messages: [{ role: 'user', content: 'hi' }] }
    });
    expect(dispatch.statusCode).toBe(409);
    expect(JSON.parse(dispatch.body).error.code).toBe('provider_disabled');

    // Let the fire-and-forget persistence write settle before cleanup.
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rm(join(path, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });

  it('persists the override and reloads it on the next boot', async () => {
    const path = await tempStatePath();
    try {
      const first = buildServer({ gatewayApiKeys: ['local-key'], providerStatePath: path });
      await first.inject({
        method: 'PUT',
        url: '/v1/ai/providers/openai/enabled',
        headers: authHeaders,
        payload: { enabled: false }
      });
      // The persistence write is fire-and-forget — give it a beat.
      await new Promise((resolve) => setTimeout(resolve, 100));
      await first.close();

      const raw = JSON.parse(await readFile(path, 'utf8'));
      expect(raw.overrides).toEqual({ openai: false });

      const second = buildServer({ gatewayApiKeys: ['local-key'], providerStatePath: path });
      const models = JSON.parse(
        (await second.inject({ method: 'GET', url: '/v1/models', headers: authHeaders })).body
      ).data as Array<{ owned_by: string }>;
      expect(models.some((model) => model.owned_by === 'openai')).toBe(false);
      await second.close();
    } finally {
      await rm(join(path, '..'), { recursive: true, force: true });
    }
  });

  it('DELETE clears the override and the provider returns to its env default', async () => {
    const path = await tempStatePath();
    const app = buildServer({ gatewayApiKeys: ['local-key'], providerStatePath: path });

    await app.inject({
      method: 'PUT',
      url: '/v1/ai/providers/openai/enabled',
      headers: authHeaders,
      payload: { enabled: false }
    });
    const remove = await app.inject({
      method: 'DELETE',
      url: '/v1/ai/providers/openai/enabled',
      headers: authHeaders
    });
    expect(remove.statusCode).toBe(204);

    const providers = JSON.parse(
      (
        await app.inject({ method: 'GET', url: '/v1/ai/providers', headers: authHeaders })
      ).body
    ).providers as Array<{ id: string; enabled: boolean; enabledOverridden?: boolean }>;
    const openai = providers.find((provider) => provider.id === 'openai');
    expect(openai).toMatchObject({ enabled: true });
    expect(openai?.enabledOverridden).toBeUndefined();

    // Idempotent: clearing an unoverridden provider stays a 204.
    const again = await app.inject({
      method: 'DELETE',
      url: '/v1/ai/providers/openai/enabled',
      headers: authHeaders
    });
    expect(again.statusCode).toBe(204);

    await app.close();
    await new Promise((resolve) => setTimeout(resolve, 100));
    await rm(join(path, '..'), { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
  });
});
