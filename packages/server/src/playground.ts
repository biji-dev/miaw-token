import { existsSync } from 'node:fs';
import { readFile } from 'node:fs/promises';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import fastifyStatic from '@fastify/static';
import type { FastifyInstance } from 'fastify';
import { staticHintPage } from './openapi.js';

/**
 * Serves the model comparison playground — the built React app from
 * packages/playground/dist — at /playground. Like the docs outputs, the build
 * is not committed: when it is absent the entry route explains how to generate
 * it; unknown paths under /playground re-serve the SPA shell so client-side
 * navigation keeps working.
 */
export async function registerPlayground(app: FastifyInstance): Promise<void> {
  if (playgroundDir) {
    await app.register(
      async (scope) => {
        const shell = await readFile(join(playgroundDir, 'index.html'), 'utf8');

        await scope.register(fastifyStatic, {
          root: playgroundDir,
          prefix: '/',
          decorateReply: false
        });

        scope.setNotFoundHandler(async (_request, reply) => {
          return reply.type('text/html; charset=utf-8').send(shell);
        });
      },
      { prefix: '/playground' }
    );
  }

  app.get('/playground', { schema: { hide: true } }, async (_request, reply) => {
    if (!playgroundDir) {
      return reply
        .type('text/html; charset=utf-8')
        .send(
          staticHintPage(
            'Playground',
            'The model comparison playground is a Vite + React app whose build output is not committed to the repository.',
            'npm run playground:build'
          )
        );
    }
    return reply.redirect('/playground/');
  });
}

// Built playground output lives at <repo-root>/packages/playground/dist, next
// to this package; optional at runtime like the docs outputs.
const playgroundOutputDir = fileURLToPath(new URL('../../playground/dist', import.meta.url));
const playgroundDir: string | null = existsSync(playgroundOutputDir) ? playgroundOutputDir : null;
