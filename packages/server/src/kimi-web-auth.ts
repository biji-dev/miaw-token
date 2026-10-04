import { runKimiWebLoginCapture } from './kimi-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runKimiWebLoginCapture({
    log: (message) => console.log(message)
  });

  const parts = [
    result.session.refreshToken ? 'refresh token' : null,
    result.session.accessToken ? 'access token' : null,
    result.session.deviceId ? 'device id' : null
  ].filter((part): part is string => part !== null);
  console.log(`Signed in (${parts.join(' + ')} captured).`);
  console.log(`Session saved to ${result.filePath}`);
  console.log(`Capture manifest saved to ${result.manifestPath}`);
  console.log('No tokens were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
