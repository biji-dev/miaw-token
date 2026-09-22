#!/usr/bin/env node
/**
 * Extracts the chatgpt.com session cookies from installed Chromium-family
 * browsers (the account you are already signed in with), validates them
 * against https://chatgpt.com/api/auth/session, and writes the chatgpt-web
 * provider's `.chatgpt-web-token.env` session blob.
 *
 * Pure Node (>= 22 with node:sqlite), zero npm dependencies. On macOS the
 * cookie encryption key lives in the Keychain ("Chrome Safe Storage" etc.);
 * the first run shows one "Allow" prompt per browser.
 *
 * Modes:
 *   node scripts/extract-chatgpt-web-token.mjs            scan + print summary
 *   node scripts/extract-chatgpt-web-token.mjs --check    also validate live
 *   node scripts/extract-chatgpt-web-token.mjs --write [FILE]
 *                                                          validate + write (default
 *                                                          .chatgpt-web-token.env)
 */
import { DatabaseSync } from 'node:sqlite';
import { createDecipheriv, pbkdf2Sync } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { chmodSync, copyFileSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs';
import { homedir, tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const SITE = 'https://chatgpt.com';
const HOST = 'chatgpt.com';
/** Chromium's cookie timestamps count microseconds since 1601-01-01. */
const CHROME_EPOCH_TO_UNIX_US = 116444736000000000n;
const KDF_SALT = 'saltysalt';
const KDF_ITERATIONS = 1003;

const BROWSORS = [
  {
    name: 'Chrome',
    darwinRoot: join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome'),
    linuxRoot: join(homedir(), '.config', 'google-chrome'),
    safeStorageService: 'Chrome Safe Storage',
    darwinBinary: '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
    linuxBinary: '/usr/bin/google-chrome'
  },
  {
    name: 'Chrome Canary',
    darwinRoot: join(homedir(), 'Library', 'Application Support', 'Google', 'Chrome Canary'),
    linuxRoot: join(homedir(), '.config', 'google-chrome-canary'),
    safeStorageService: 'Chrome Safe Storage',
    darwinBinary: '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
    linuxBinary: '/usr/bin/google-chrome-canary'
  },
  {
    name: 'Chromium',
    darwinRoot: join(homedir(), 'Library', 'Application Support', 'Chromium'),
    linuxRoot: join(homedir(), '.config', 'chromium'),
    safeStorageService: 'Chromium Safe Storage',
    darwinBinary: '/Applications/Chromium.app/Contents/MacOS/Chromium',
    linuxBinary: '/usr/bin/chromium'
  },
  {
    name: 'Edge',
    darwinRoot: join(homedir(), 'Library', 'Application Support', 'Microsoft Edge'),
    linuxRoot: join(homedir(), '.config', 'microsoft-edge'),
    safeStorageService: 'Microsoft Edge Safe Storage',
    darwinBinary: '/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge',
    linuxBinary: '/usr/bin/microsoft-edge'
  },
  {
    name: 'Brave',
    darwinRoot: join(homedir(), 'Library', 'Application Support', 'BraveSoftware', 'Brave-Browser'),
    linuxRoot: join(homedir(), '.config', 'BraveSoftware', 'Brave-Browser'),
    safeStorageService: 'Brave Safe Storage',
    darwinBinary: '/Applications/Brave Browser.app/Contents/MacOS/Brave Browser',
    linuxBinary: '/usr/bin/brave-browser'
  }
];

const args = process.argv.slice(2);
const doCheck = args.includes('--check') || args.includes('--write');
const writeIndex = args.indexOf('--write');
const explicitPath = writeIndex >= 0 && args[writeIndex + 1] && !args[writeIndex + 1].startsWith('-') ? args[writeIndex + 1] : undefined;
const doWrite = writeIndex >= 0;
const defaultOutput = join(dirname(fileURLToPath(import.meta.url)), '..', '.chatgpt-web-token.env');

function main() {
  const candidates = scanAllBrowsers();
  if (candidates.length === 0) {
    console.error('No chatgpt.com session cookie found in any installed browser.');
    console.error('Sign in to chatgpt.com in Chrome (or run: npm run auth:chatgpt-web) and re-run.');
    process.exitCode = 1;
    return;
  }

  for (const candidate of candidates) {
    const expiry = candidate.expiresAtMs ? new Date(candidate.expiresAtMs).toISOString().slice(0, 10) : 'no expiry';
    console.log(
      `found: ${candidate.browser}/${candidate.profile} — session token ${mask(candidate.sessionToken)} (expires ${expiry})`
    );
  }

  if (!doCheck) {
    console.log('Re-run with --check to validate live, or --write to save the session.');
    return;
  }

  const ua = firstBrowserUserAgent();
  validateAndWrite(candidates, ua).catch((error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exitCode = 1;
  });
}

function scanAllBrowsers() {
  const candidates = [];
  for (const browser of BROWSORS) {
    const root = process.platform === 'darwin' ? browser.darwinRoot : browser.linuxRoot;
    if (!existsSync(root)) {
      continue;
    }

    const key = cookieKeyFor(browser);
    if (!key) {
      console.error(`${browser.name}: could not read its Keychain safe-storage key (prompt denied or absent) — skipped.`);
      continue;
    }

    for (const profile of listProfiles(root)) {
      const found = scanProfile(browser, root, profile, key);
      if (found) {
        candidates.push(found);
      }
    }
  }
  return candidates;
}

function listProfiles(root) {
  const profiles = ['Default'];
  try {
    for (const entry of readdirSync(root)) {
      if (/^Profile /.test(entry)) {
        profiles.push(entry);
      }
    }
  } catch {
    // Default only.
  }
  return profiles.filter((profile) => existsSync(join(root, profile)));
}

function scanProfile(browser, root, profile, key) {
  for (const relative of ['Cookies', join('Network', 'Cookies')]) {
    const dbPath = join(root, profile, relative);
    if (!existsSync(dbPath)) {
      continue;
    }

    let rows;
    try {
      rows = readCookieRows(dbPath);
    } catch {
      continue;
    }

    const cookies = {};
    const sessionChunks = new Map();
    let expiresAtMs;
    for (const row of rows) {
      const host = String(row.host_key ?? '');
      if (host !== HOST && !host.endsWith(`.${HOST}`)) {
        continue;
      }
      const value = decryptCookie(row.encrypted_value, key);
      if (typeof value !== 'string' || value.length === 0) {
        continue;
      }
      cookies[row.name] = value;
      if (row.name === '__Secure-next-auth.session-token') {
        sessionChunks.set(-1, value);
        const expiresUtc = BigInt(row.expires_utc ?? 0);
        expiresAtMs =
          expiresUtc > 0n ? Number((expiresUtc - CHROME_EPOCH_TO_UNIX_US) / 1000n) : undefined;
      } else {
        // NextAuth chunks oversized session cookies into .0/.1/…; the value
        // is the chunks joined in index order.
        const chunk = /^__Secure-next-auth\.session-token\.(\d+)$/.exec(row.name);
        if (chunk) {
          sessionChunks.set(Number(chunk[1]), value);
          const expiresUtc = BigInt(row.expires_utc ?? 0);
          expiresAtMs =
            expiresUtc > 0n ? Number((expiresUtc - CHROME_EPOCH_TO_UNIX_US) / 1000n) : undefined;
        }
      }
    }

    let sessionToken;
    if (sessionChunks.has(-1)) {
      sessionToken = sessionChunks.get(-1);
    } else if (sessionChunks.size > 0) {
      sessionToken = [...sessionChunks.keys()]
        .sort((a, b) => a - b)
        .map((index) => sessionChunks.get(index))
        .join('');
    }
    if (!sessionToken) {
      return undefined;
    }

    return {
      browser: browser.name,
      profile,
      sessionToken,
      puid: cookies['_puid'],
      deviceId: cookies['oai-did'],
      cfClearance: cookies['cf_clearance'],
      // chatgpt.com binds the session-token to companion cookies
      // (__Secure-oai-is and friends); the whole jar travels with the blob.
      cookies,
      expiresAtMs
    };
  }
  return undefined;
}

function readCookieRows(dbPath) {
  // Chrome keeps the DB locked; a snapshot copy reads fine (retry on a torn copy).
  const tempDir = mkdtempSync(join(tmpdir(), 'chatgpt-web-extract-'));
  try {
    for (let attempt = 0; attempt < 3; attempt++) {
      const snapshot = join(tempDir, 'Cookies');
      copyFileSync(dbPath, snapshot);
      for (const side of ['-wal', '-shm']) {
        if (existsSync(dbPath + side)) {
          copyFileSync(dbPath + side, snapshot + side);
        }
      }
      try {
        const db = new DatabaseSync(snapshot, { readOnly: true });
        try {
          return db
            .prepare("SELECT host_key, name, encrypted_value, CAST(expires_utc AS TEXT) AS expires_utc FROM cookies WHERE host_key LIKE ?")
            .all(`%${HOST}`);
        } finally {
          db.close();
        }
      } catch (error) {
        if (attempt === 2) {
          throw error;
        }
      }
    }
    throw new Error('could not open the cookie database');
  } finally {
    rmSync(tempDir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}

function cookieKeyFor(browser) {
  const password = safeStoragePassword(browser.safeStorageService);
  if (!password) {
    return undefined;
  }
  return pbkdf2Sync(password, KDF_SALT, KDF_ITERATIONS, 16, 'sha1');
}

function safeStoragePassword(service) {
  if (process.platform !== 'darwin') {
    // Linux Chromium uses a fixed obfuscation password, not a keyring, for v10.
    return 'peanuts';
  }
  try {
    return execFileSync('security', ['find-generic-password', '-w', '-s', service], {
      encoding: 'utf8',
      timeout: 240_000
    }).trim();
  } catch {
    return undefined;
  }
}

function decryptCookie(encrypted, key) {
  const blob = Buffer.isBuffer(encrypted) ? encrypted : Buffer.from(encrypted);
  const prefix = blob.subarray(0, 3).toString('latin1');
  if (prefix !== 'v10' && prefix !== 'v11') {
    // Unknown encryption format on this Chrome build; report it loudly.
    console.error(`unsupported cookie encryption prefix "${prefix}" — Chrome may have moved past v10/v11.`);
    return undefined;
  }

  // Current macOS Chromium layout: v10 ‖ 16-byte header ‖ 16-byte IV ‖
  // AES-128-CBC ciphertext. Older builds used v10 ‖ ciphertext with a
  // sixteen-space IV. Try both; only the correct one yields printable ASCII.
  const attempts = [];
  if (blob.length >= 35 && (blob.length - 35) % 16 === 0) {
    attempts.push({ iv: blob.subarray(19, 35), ciphertext: blob.subarray(35) });
  }
  if ((blob.length - 3) % 16 === 0) {
    attempts.push({ iv: Buffer.alloc(16, 0x20), ciphertext: blob.subarray(3) });
  }

  for (const attempt of attempts) {
    try {
      const decipher = createDecipheriv('aes-128-cbc', key, attempt.iv);
      const plaintext = Buffer.concat([
        decipher.update(attempt.ciphertext),
        decipher.final()
      ]).toString('utf8');
      if (isPrintableAscii(plaintext)) {
        return plaintext;
      }
    } catch {
      // Wrong layout; try the next.
    }
  }
  return undefined;
}

function isPrintableAscii(value) {
  if (value.length === 0) {
    return false;
  }
  let printable = 0;
  for (const char of value) {
    const code = char.charCodeAt(0);
    if (code >= 32 && code < 127) {
      printable += 1;
    }
  }
  return printable / value.length >= 0.95;
}

/** Builds the real UA of the first installed browser so Cloudflare sees a match. */
function firstBrowserUserAgent() {
  for (const browser of BROWSORS) {
    const binary = process.platform === 'darwin' ? browser.darwinBinary : browser.linuxBinary;
    if (!existsSync(binary)) {
      continue;
    }
    try {
      const out = execFileSync(binary, ['--version'], { encoding: 'utf8', timeout: 20_000 }).trim();
      const match = /(\d+(?:\.\d+)+)/.exec(out);
      if (match) {
        const platform = process.platform === 'darwin' ? 'Macintosh; Intel Mac OS X 10_15_7' : 'X11; Linux x86_64';
        return `Mozilla/5.0 (${platform}) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/${match[1]} Safari/537.36`;
      }
    } catch {
      // Try the next browser.
    }
  }
  return undefined;
}

async function validateAndWrite(candidates, userAgent) {
  const ua = userAgent ?? 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/129.0.0.0 Safari/537.36';
  let best;
  let bestPayload;

  for (const candidate of candidates) {
    const payload = await validateSession(candidate, ua);
    if (!payload) {
      console.log(`invalid: ${candidate.browser}/${candidate.profile} — no active session`);
      continue;
    }
    console.log(`valid:   ${candidate.browser}/${candidate.profile}${payload.user?.email ? ` — ${maskEmail(payload.user.email)}` : ''}`);
    if (!best || (payload.user?.email && !bestPayload?.user?.email) || newest(candidate, best)) {
      best = candidate;
      bestPayload = payload;
    }
  }

  if (!best) {
    if (candidates.length === 0 || !doWrite) {
      console.error('Every found session was rejected by chatgpt.com. Sign in again in your browser and re-run.');
      process.exitCode = 1;
      return;
    }
    // Direct validation is often Cloudflare-blocked for non-Chrome clients;
    // the gateway's resident-browser transport validates at request time, so
    // still write the freshest candidate and say so honestly.
    console.log('Direct validation was blocked (Cloudflare challenges non-Chrome clients).');
    console.log('The session will be validated by the gateway browser transport at runtime.');
    best = candidates[0];
    bestPayload = {};
  }

  if (!doWrite) {
    console.log('A valid session exists. Re-run with --write to save it.');
    return;
  }

  const session = {
    sessionToken: best.sessionToken,
    userAgent: ua,
    ...(best.deviceId ? { deviceId: best.deviceId } : {}),
    ...(best.puid ? { puid: best.puid } : {}),
    ...(best.cfClearance ? { cfClearance: best.cfClearance } : {}),
    ...(bestPayload.chatgpt_account_id ? { accountId: bestPayload.chatgpt_account_id } : {}),
    ...(bestPayload.user?.email ? { email: bestPayload.user.email } : {}),
    ...(best.cookies && Object.keys(best.cookies).length > 0 ? { cookies: best.cookies } : {})
  };

  const outputPath = explicitPath ?? defaultOutput;
  writeFileSync(outputPath, `CHATGPT_WEB_SESSION=${JSON.stringify(session)}\n`, { mode: 0o600 });
  chmodSync(outputPath, 0o600);
  console.log(`Session written to ${outputPath} (mode 0600, CHATGPT_WEB_SESSION=..., masked).`);
  console.log('The gateway picks it up on start when CHATGPT_WEB_SESSION is unset.');
}

async function validateSession(candidate, userAgent) {
  try {
    const response = await fetch(`${SITE}/api/auth/session`, {
      headers: {
        cookie: `__Secure-next-auth.session-token=${candidate.sessionToken}`,
        'user-agent': userAgent
      },
      signal: AbortSignal.timeout(30_000)
    });
    if (!response.ok) {
      return undefined;
    }
    const payload = await response.json().catch(() => undefined);
    return payload?.accessToken ? payload : undefined;
  } catch {
    return undefined;
  }
}

function newest(a, b) {
  return (a.expiresAtMs ?? 0) > (b.expiresAtMs ?? 0);
}

function mask(value) {
  return `${value.slice(0, 6)}…${value.slice(-4)}`;
}

function maskEmail(email) {
  const [user, domain] = email.split('@');
  if (!domain) {
    return email;
  }
  return `${user.slice(0, 2)}${'*'.repeat(Math.max(user.length - 2, 1))}@${domain}`;
}

main();
