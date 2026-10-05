import { runMinimaxWebLoginCapture } from './minimax-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runMinimaxWebLoginCapture({
    log: (message) => console.log(message)
  });

  const parts = [
    result.session.token ? 'JWT' : null,
    result.session.fingerprint ? `fingerprint (${Object.keys(result.session.fingerprint).length} params)` : null,
    result.session.userAgent ? 'user agent' : null
  ].filter((part): part is string => part !== null);
  console.log(`Signed in (${parts.join(' + ')} captured).`);
  console.log(`Session saved to ${result.filePath}`);
  console.log(`Capture manifest saved to ${result.manifestPath}`);
  console.log('No secrets were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
