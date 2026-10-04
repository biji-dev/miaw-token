import { runGrokWebLoginCapture } from './grok-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runGrokWebLoginCapture({
    log: (message) => console.log(message)
  });

  console.log('Signed in to grok.com.');
  if (result.session.userId) {
    console.log(`User id captured (${result.session.userId.slice(0, 4)}…).`);
  }
  console.log(`Session saved to ${result.filePath}`);
  console.log(`Capture manifest saved to ${result.manifestPath}`);
  console.log('No tokens were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
