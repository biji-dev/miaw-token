import { runMimoWebLoginCapture } from './mimo-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runMimoWebLoginCapture({
    log: (message) => console.log(message)
  });

  const parts = [
    result.session.serviceToken ? 'serviceToken' : null,
    result.session.userId ? 'userId' : null,
    result.session.cookieHeader ? 'traffic cookie header' : null
  ].filter((part): part is string => part !== null);
  console.log(`Signed in (${parts.join(' + ')} captured).`);
  console.log(`Session saved to ${result.filePath}`);
  console.log(`Capture manifest saved to ${result.manifestPath}`);
  console.log('No cookies were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}
