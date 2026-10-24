import { afterEach, describe, expect, it, vi } from 'vitest';
import { harvestSession, pollForSessionCookie, reassembleSessionToken } from './chatgpt-web-login.js';

const SITE = 'https://chatgpt.com';

interface FakeContextOptions {
  /** Returns the jar served for each poll; a new array = the cookie state changed. */
  cookies: () => Array<{ name: string; value: string; domain: string }>;
  /** Sequential /api/auth/session payloads; the last one repeats. */
  responses: Record<string, unknown>[];
}

function fakeContext(options: FakeContextOptions) {
  let responseIndex = 0;
  const probeCount = { value: 0 };
  const context = {
    isClosed: () => false,
    cookies: async () => options.cookies(),
    request: {
      get: async () => {
        probeCount.value += 1;
        const payload =
          options.responses[Math.min(responseIndex, options.responses.length - 1)] ?? {};
        responseIndex += 1;
        return { json: async () => payload };
      }
    }
  };
  return { context, probeCount };
}

const sessionCookie = (value: string) => [
  { name: '__Secure-next-auth.session-token', value, domain: 'chatgpt.com' },
  { name: 'cf_clearance', value: 'clearance-fixture', domain: '.chatgpt.com' }
];

/**
 * The 2026-10 drift shape: the session cookie is a chunked JWE — NextAuth
 * splits it into .0/.1 (no plain-name cookie exists at all).
 */
const chunkedSessionCookie = (parts: [string, string]) => [
  { name: '__Secure-next-auth.session-token.0', value: parts[0], domain: 'chatgpt.com' },
  { name: '__Secure-next-auth.session-token.1', value: parts[1], domain: 'chatgpt.com' },
  { name: 'cf_clearance', value: 'clearance-fixture', domain: '.chatgpt.com' }
];

afterEach(() => {
  vi.useRealTimers();
});

describe('pollForSessionCookie', () => {
  it('rejects an anonymous session cookie instead of saving a fake login', async () => {
    vi.useFakeTimers();
    const { context, probeCount } = fakeContext({
      cookies: () => sessionCookie('anonymous-session-fixture'),
      // next-auth answers 200 with an empty object for logged-out visitors.
      responses: [{}]
    });
    const messages: string[] = [];
    const poll = pollForSessionCookie(context as never, SITE, 60_000, (m) => messages.push(m));
    // Attach the rejection handler before advancing the clock so the
    // deadline rejection is never momentarily unhandled.
    const expectation = expect(poll).rejects.toThrow(/No signed-in chatgpt\.com session appeared/);

    await vi.advanceTimersByTimeAsync(60_000);

    await expectation;
    expect(messages).toContain(
      'chatgpt-web: an anonymous session cookie appeared — finish the real sign-in in the window.'
    );
    // The endpoint probe is throttled, not once per 2s poll.
    expect(probeCount.value).toBeLessThanOrEqual(6);
  });

  it('captures the login once the sign-in replaces the cookie with a real session', async () => {
    vi.useFakeTimers();
    let signedIn = false;
    const { context } = fakeContext({
      cookies: () => sessionCookie(signedIn ? 'real-session-fixture' : 'anonymous-session-fixture'),
      responses: [
        {},
        { accessToken: 'token-fixture', user: { email: 'user@example.test' }, chatgpt_account_id: 'acct-fixture' }
      ]
    });
    const poll = pollForSessionCookie(context as never, SITE, 60_000, () => {});

    // First poll validates the anonymous cookie and keeps waiting.
    await vi.advanceTimersByTimeAsync(2_000);
    // The sign-in lands: the cookie value changes, the next probe sees it.
    signedIn = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(2_000);

    const captured = await poll;
    expect(captured.email).toBe('user@example.test');
    expect(captured.accountId).toBe('acct-fixture');
  });

  it('re-probes periodically even while the anonymous cookie value never changes', async () => {
    vi.useFakeTimers();
    const { context, probeCount } = fakeContext({
      cookies: () => sessionCookie('anonymous-session-fixture'),
      // A late payload flip: the periodic fallback probe must catch it.
      responses: [{}, { accessToken: 'token-fixture', user: { email: 'user@example.test' } }]
    });
    const poll = pollForSessionCookie(context as never, SITE, 120_000, () => {});

    // 40s of unchanged anonymous cookie: at least one fallback probe beyond
    // the initial one (15s cadence), but far fewer than the 2s poll count.
    await vi.advanceTimersByTimeAsync(40_000);

    const captured = await poll;
    expect(captured.email).toBe('user@example.test');
    expect(probeCount.value).toBeGreaterThanOrEqual(2);
    expect(probeCount.value).toBeLessThanOrEqual(4);
  });

  it('recognizes a chunked session cookie — the plain name no longer appears', async () => {
    vi.useFakeTimers();
    let signedIn = false;
    const { context, probeCount } = fakeContext({
      cookies: () =>
        signedIn
          ? chunkedSessionCookie(['jwe-part-0-', 'jwe-part-1'])
          : chunkedSessionCookie(['anon-part-0-', 'anon-part-1']),
      responses: [
        {},
        { accessToken: 'token-fixture', user: { email: 'user@example.test' }, chatgpt_account_id: 'acct-fixture' }
      ]
    });
    const poll = pollForSessionCookie(context as never, SITE, 60_000, () => {});

    await vi.advanceTimersByTimeAsync(2_000);
    signedIn = true;
    await vi.advanceTimersByTimeAsync(2_000);
    await vi.advanceTimersByTimeAsync(2_000);

    const captured = await poll;
    expect(captured.email).toBe('user@example.test');
    expect(probeCount.value).toBeGreaterThanOrEqual(1);
  });
});

describe('reassembleSessionToken', () => {
  it('joins numbered chunks in index order', () => {
    expect(
      reassembleSessionToken(chunkedSessionCookie(['aaa.', 'bbb']))
    ).toBe('aaa.bbb');
  });

  it('keeps the longest candidate when the site holds host-only and domain copies', () => {
    expect(
      reassembleSessionToken([
        { name: '__Secure-next-auth.session-token.0', value: 'short.', domain: 'chatgpt.com' },
        { name: '__Secure-next-auth.session-token.1', value: 'x', domain: 'chatgpt.com' },
        { name: '__Secure-next-auth.session-token.0', value: 'the-longer-copy.', domain: '.chatgpt.com' },
        { name: '__Secure-next-auth.session-token.1', value: 'wins', domain: '.chatgpt.com' }
      ])
    ).toBe('the-longer-copy.wins');
  });

  it('still reads the legacy unchunked cookie and returns undefined without any', () => {
    expect(reassembleSessionToken(sessionCookie('plain-token'))).toBe('plain-token');
    expect(reassembleSessionToken([{ name: 'cf_clearance', value: 'x', domain: 'chatgpt.com' }])).toBeUndefined();
  });
});

describe('harvestSession', () => {
  it('reassembles the chunked session token and records the chunked jar', async () => {
    const captured = {
      cookies: chunkedSessionCookie(['jwe-part-0-', 'jwe-part-1']),
      email: 'user@example.test',
      accountId: 'acct-fixture'
    };
    const session = await harvestSession(
      { cookies: async () => [] } as never,
      SITE,
      captured,
      { evaluate: async () => 'AgentChrome/155' } as never
    );

    expect(session.sessionToken).toBe('jwe-part-0-jwe-part-1');
    expect(session.userAgent).toBe('AgentChrome/155');
    expect(session.cookies).toMatchObject({
      '__Secure-next-auth.session-token.0': 'jwe-part-0-',
      '__Secure-next-auth.session-token.1': 'jwe-part-1'
    });
  });
});
