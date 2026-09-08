import { runOpenAISubscriptionBrowserLogin } from '@miaw-token/ai';
import { resolveOpenAISubscriptionCredentialsPath } from '@miaw-token/core';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runOpenAISubscriptionBrowserLogin({
    onStatus: (message) => console.log(message)
  });

  const label = result.email ? ` as ${result.email}` : '';
  console.log(`Signed in${label}.`);
  console.log(`Credentials saved to ${resolveOpenAISubscriptionCredentialsPath(process.env)}`);
  console.log('No access or refresh tokens were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
