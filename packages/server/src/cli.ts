import { buildServer, readServerOptionsFromEnv } from './index.js';
import { loadEnv } from './env.js';

loadEnv();

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const app = buildServer({
  ...readServerOptionsFromEnv(),
  logger: true
});

await app.listen({ host, port });
