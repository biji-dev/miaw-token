import { runQwencloudWebLoginCapture } from './qwencloud-web-login.js';
import { loadEnv } from './env.js';

loadEnv();

try {
  const result = await runQwencloudWebLoginCapture({
    log: (message) => console.log(message)
  });

  const label = result.session.email ? ` as ${maskEmail(result.session.email)}` : '';
  console.log(`Signed in${label}.`);
  console.log(`Session saved to ${result.filePath}`);
  console.log('No cookies or tokens were printed.');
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
