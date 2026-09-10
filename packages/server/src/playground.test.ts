import { existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { describe, expect, it } from 'vitest';
import { buildServer } from './index.js';

// The playground is optional generated output (like the docs sites): tests
// assert the served behavior for whichever state the checkout is in.
const playgroundIndex = fileURLToPath(new URL('../../playground/dist/index.html', import.meta.url));
const playgroundBuilt = existsSync(playgroundIndex);

describe('playground', () => {
  it('serves the built app at /playground', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const entry = await app.inject({ method: 'GET', url: '/playground' });

    if (playgroundBuilt) {
      expect(entry.statusCode).toBe(302);
      expect(entry.headers.location).toBe('/playground/');

      const page = await app.inject({ method: 'GET', url: '/playground/' });
      expect(page.statusCode).toBe(200);
      expect(page.headers['content-type']).toContain('text/html');
      expect(page.body).toContain('miaw playground');
    } else {
      expect(entry.statusCode).toBe(200);
      expect(entry.headers['content-type']).toContain('text/html');
      expect(entry.body).toContain('npm run playground:build');
    }

    await app.close();
  });

  it('does not require a gateway key', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const entry = await app.inject({ method: 'GET', url: '/playground' });
    expect([200, 302]).toContain(entry.statusCode);

    await app.close();
  });

  it('serves the SPA shell for unknown paths when built', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const unknown = await app.inject({ method: 'GET', url: '/playground/this-route-is-client-side' });

    if (playgroundBuilt) {
      expect(unknown.statusCode).toBe(200);
      expect(unknown.headers['content-type']).toContain('text/html');
      expect(unknown.body).toContain('miaw playground');
    } else {
      expect(unknown.statusCode).toBe(404);
    }

    await app.close();
  });

  it('serves hashed assets with their mime type when built', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    if (playgroundBuilt) {
      const page = await app.inject({ method: 'GET', url: '/playground/' });
      const assetPath = page.body.match(/src="(\/playground\/assets\/[^"]+\.js)"/)?.[1];

      expect(assetPath, 'index.html references a hashed JS asset').toBeTruthy();
      const asset = await app.inject({ method: 'GET', url: assetPath! });
      expect(asset.statusCode).toBe(200);
      expect(asset.headers['content-type']).toContain('javascript');
    }

    await app.close();
  });

  it('keeps the playground routes out of the OpenAPI document', async () => {
    const app = buildServer({ gatewayApiKeys: ['local-key'] });

    const spec = await app.inject({ method: 'GET', url: '/openapi.json' });
    expect(spec.statusCode).toBe(200);

    const paths = Object.keys(JSON.parse(spec.body).paths);
    expect(paths).not.toContain('/playground');
    expect(paths.some((path: string) => path.startsWith('/playground/'))).toBe(false);

    await app.close();
  });
});
