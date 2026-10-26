import { describe, expect, it } from 'vitest';
import { buildServer } from './index.js';

const expectedOperations: Record<string, string[]> = {
  '/healthz': ['get'],
  '/v1/models': ['get'],
  '/v1/chat/completions': ['post'],
  '/v1/responses': ['post'],
  '/v1/images/generations': ['post'],
  '/v1/images/edits': ['post'],
  '/v1/audio/speech': ['post'],
  '/v1/audio/transcriptions': ['post'],
  '/v1/audio/translations': ['post'],
  '/v1/messages': ['post'],
  '/v1/messages/count_tokens': ['post'],
  '/v1/ai/schema': ['get'],
  '/v1/ai/providers': ['get'],
  '/v1/ai/models': ['get'],
  '/v1/ai/generate': ['post'],
  '/v1/ai/credentials': ['get'],
  '/v1/ai/credentials/{provider}': ['put', 'delete'],
  '/v1/ai/providers/{provider}/login': ['post'],
  '/v1/ai/providers/{provider}/browser-login': ['post'],
  '/v1/ai/providers/{provider}/key-status': ['get'],
  '/v1/ai/providers/{provider}/enabled': ['put', 'delete'],
  '/v1/ai/auth/callback': ['get']
};

const publicOperations = ['GET /healthz', 'GET /v1/ai/auth/callback'];
const knownTags = ['System', 'OpenAI-compatible', 'Anthropic-compatible', 'Unified AI', 'Credentials & OAuth'];
const streamingOperations = ['POST /v1/chat/completions', 'POST /v1/responses', 'POST /v1/messages', 'POST /v1/ai/generate'];

function fetchSpec() {
  const app = buildServer({ gatewayApiKeys: ['local-key'] });
  return app.inject({ method: 'GET', url: '/openapi.json' });
}

function isRouteNotFound(statusCode: number, body: unknown): boolean {
  if (statusCode !== 404 || typeof body !== 'object' || body === null) {
    return false;
  }
  const message = (body as { message?: string }).message ?? '';
  return /Route .* not found/.test(message);
}

describe('openapi document', () => {
  it('serves a valid OpenAPI document at /openapi.json', async () => {
    const response = await fetchSpec();

    expect(response.statusCode).toBe(200);
    expect(response.headers['content-type']).toContain('application/json');

    const spec = response.json();
    expect(spec.openapi).toMatch(/^3\./);
    expect(spec.info.title).toBe('miaw-token gateway API');
    expect(spec.info.version).toBe('0.1.0');
    expect(Object.keys(spec.components.securitySchemes).sort()).toEqual([
      'GatewayApiKeyAuth',
      'GatewayBearerAuth'
    ]);
  });

  it('documents exactly the live route surface', async () => {
    const spec = (await fetchSpec()).json();

    expect(Object.keys(spec.paths).sort()).toEqual(Object.keys(expectedOperations).sort());
    for (const [path, methods] of Object.entries(expectedOperations)) {
      expect(Object.keys(spec.paths[path]).sort(), path).toEqual(methods.slice().sort());
    }
  });

  it('tags and secures every operation', async () => {
    const spec = (await fetchSpec()).json();

    for (const [path, methods] of Object.entries(expectedOperations)) {
      for (const method of methods) {
        const operation = spec.paths[path][method];
        const key = `${method.toUpperCase()} ${path}`;

        expect(operation.tags, `${key} tags`).toContainEqual(expect.any(String));
        expect(operation.tags.every((tag: string) => knownTags.includes(tag)), `${key} known tags`).toBe(true);

        if (publicOperations.includes(key)) {
          expect(operation.security, `${key} public`).toEqual([]);
        } else {
          expect(operation.security, `${key} secured`).toEqual([
            { GatewayBearerAuth: [] },
            { GatewayApiKeyAuth: [] }
          ]);
        }

        expect(operation.responses, `${key} responses`).toBeTruthy();
      }
    }
  });

  it('documents streaming responses with both content types', async () => {
    const spec = (await fetchSpec()).json();

    for (const key of streamingOperations) {
      const [, path] = key.split(' ');
      const contentTypes = Object.keys(spec.paths[path].post.responses['200'].content);
      expect(contentTypes.sort(), key).toEqual(['application/json', 'text/event-stream']);
    }
  });

  it('keeps documentation-only constraints in the served spec', async () => {
    const spec = (await fetchSpec()).json();
    const schemas = spec.components.schemas;

    expect(schemas.OpenAIChatCompletionRequest.required).toEqual(['model', 'messages']);
    expect(schemas.AnthropicMessageRequest.required).toEqual(['model', 'max_tokens', 'messages']);
    expect(schemas.AiGenerateRequest.required).toEqual(['model']);
    expect(schemas.AiGenerateRequest.oneOf).toEqual([{ required: ['prompt'] }, { required: ['messages'] }]);
    expect(schemas.CredentialSetRequest.required).toEqual(['type', 'value']);
    expect(schemas.CredentialSetRequest.properties.type.enum).toEqual(['api-key', 'oauth']);
    expect(schemas.ChatMessage.properties.role.enum).toEqual(['system', 'user', 'assistant', 'tool']);
  });

  it('serves the same document on every request', async () => {
    const first = await fetchSpec();
    const second = await fetchSpec();

    expect(second.json()).toEqual(first.json());
  });

  it('exposes a runnable operation for every documented path', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    for (const [path, methods] of Object.entries(expectedOperations)) {
      for (const method of methods) {
        const response = await app.inject({
          method: method.toUpperCase(),
          url: path.replace('{provider}', 'openai'),
          ...(method === 'post' || method === 'put' ? { payload: {} } : {})
        });

        const body = (() => {
          try {
            return response.json();
          } catch {
            return undefined;
          }
        })();

        expect(isRouteNotFound(response.statusCode, body), `${method.toUpperCase()} ${path}`).toBe(false);
      }
    }
  });

  it('maps schema validation failures to 400 with the OpenAI envelope', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const response = await app.inject({
      method: 'POST',
      url: '/v1/ai/generate',
      headers: { authorization: 'Bearer local-key' },
      payload: { model: 'coding-fast', prompt: 'hello', temperature: {} }
    });

    expect(response.statusCode).toBe(400);
    expect(response.json()).toEqual({
      error: {
        message: expect.any(String),
        type: 'invalid_request_error',
        code: 'invalid_request'
      }
    });
  });
});

describe('scalar api reference', () => {
  it('redirects /docs/api to the reference page', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const redirect = await app.inject({ method: 'GET', url: '/docs/api' });
    expect(redirect.statusCode).toBe(301);
    expect(redirect.headers.location).toBe('/docs/api/');

    const page = await app.inject({ method: 'GET', url: '/docs/api/' });
    expect(page.statusCode).toBe(200);
    expect(page.headers['content-type']).toContain('text/html');
    expect(page.body).toContain('Scalar API Reference');

    await app.close();
  });

  it('does not require a gateway key', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const page = await app.inject({ method: 'GET', url: '/docs/api/' });
    expect(page.statusCode).toBe(200);

    const spec = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(spec.statusCode).toBe(200);

    await app.close();
  });

  it('serves the @miaw-token/ai library reference at /docs/lib', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const entry = await app.inject({ method: 'GET', url: '/docs/lib' });

    if (entry.statusCode === 302) {
      expect(entry.headers.location).toBe('/docs/lib/');
      const page = await app.inject({ method: 'GET', url: '/docs/lib/' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('@miaw-token/ai');
    } else {
      expect(entry.statusCode).toBe(200);
      expect(entry.headers['content-type']).toContain('text/html');
      expect(entry.body).toContain('npm run docs:ai');
    }

    await app.close();
  });
});

describe('developer guides site', () => {
  it('serves the generated VitePress site at /docs', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const entry = await app.inject({ method: 'GET', url: '/docs' });

    if (entry.statusCode === 302) {
      expect(entry.headers.location).toBe('/docs/');
      const page = await app.inject({ method: 'GET', url: '/docs/' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('miaw-token');
    } else {
      expect(entry.statusCode).toBe(200);
      expect(entry.headers['content-type']).toContain('text/html');
      expect(entry.body).toContain('npm run docs:site');
    }

    await app.close();
  });

  it('does not require a gateway key', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const entry = await app.inject({ method: 'GET', url: '/docs' });
    expect([200, 302]).toContain(entry.statusCode);

    await app.close();
  });

  it('redirects the former /docs/ai path to /docs/lib', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const redirect = await app.inject({ method: 'GET', url: '/docs/ai' });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe('/docs/lib/');

    await app.close();
  });

  it('redirects the gateway root to the guides', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const redirect = await app.inject({ method: 'GET', url: '/' });
    expect(redirect.statusCode).toBe(302);
    expect(redirect.headers.location).toBe('/docs/');

    await app.close();
  });

  it('answers unknown docs paths with the site 404 page when built', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const missing = await app.inject({ method: 'GET', url: '/docs/this-page-does-not-exist.html' });
    expect(missing.statusCode).toBe(404);
    if (missing.headers['content-type']?.includes('text/html')) {
      expect(missing.body).toContain('404');
    } else {
      // Without generated guides output there is no site 404 page; the
      // gateway's JSON envelope answers instead.
      expect(JSON.parse(missing.body).statusCode).toBe(404);
    }

    await app.close();
  });

  it('keeps the documentation routes out of the OpenAPI document', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const spec = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(spec.statusCode).toBe(200);

    const paths = Object.keys(JSON.parse(spec.body).paths);
    for (const docsPath of ['/', '/docs', '/docs/', '/docs/api', '/docs/api/', '/docs/lib', '/docs/ai', '/openapi.json']) {
      expect(paths).not.toContain(docsPath);
    }

    await app.close();
  });
});
