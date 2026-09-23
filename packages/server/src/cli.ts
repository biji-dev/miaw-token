import { buildServer, readServerOptionsFromEnv } from './index.js';
import { loadEnv } from './env.js';
import { manageZaiWebSidecar } from './zai-web-sidecar.js';
import { loadQwenWebTokenFile } from './qwen-web-token-file.js';
import { loadChatgptWebTokenFile } from './chatgpt-web-token-file.js';
import { loadGeminiWebTokenFile } from './gemini-web-token-file.js';
import { loadQwencloudWebTokenFile } from './qwencloud-web-token-file.js';

loadEnv();
// Awaited: the chatgpt-web/gemini-web transport decisions below read the
// loaded sessions synchronously, so the token files must be in the
// environment first.
await loadQwenWebTokenFile();
await loadChatgptWebTokenFile();
await loadGeminiWebTokenFile();
await loadQwencloudWebTokenFile();

const host = process.env.HOST ?? '127.0.0.1';
const port = Number(process.env.PORT ?? 3000);
const serverOptions = readServerOptionsFromEnv();
const app = buildServer({
  ...serverOptions,
  logger: true
});

await app.listen({ host, port });

// The vendored Z.AI web sidecar rides along with the gateway when the
// provider is enabled and no external sidecar is already serving.
await manageZaiWebSidecar({
  enabled: serverOptions.enableZaiWebProvider === true,
  baseUrl: process.env.ZAI_WEB_BASE_URL,
  apiKey: process.env.ZAI_WEB_API_KEY,
  token: process.env.ZAI_TOKEN,
  log: (message) => app.log.info(message)
});
