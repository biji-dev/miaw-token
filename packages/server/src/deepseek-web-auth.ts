import { runDeepseekWebLoginCapture } from './deepseek-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runDeepseekWebLoginCapture({
    log: (message) => console.log(message)
  });

  const label = result.email ? ` as ${maskEmail(result.email)}` : '';
  console.log(`Signed in${label}.`);
  console.log(`Token saved to ${result.filePath}`);
  console.log(`Capture manifest saved to ${result.manifestPath}`);
  console.log('No tokens were printed.');
} catch (error) {
  console.error(error instanceof Error ? error.message : error);
  process.exitCode = 1;
}

function maskEmail(email: string): string {
  const [user, domain] = email.split('@');
  if (!domain) {
    return email;
  }
  const visible = user.slice(0, 2);
  return `${visible}${'*'.repeat(Math.max(user.length - 2, 1))}@${domain}`;
}
