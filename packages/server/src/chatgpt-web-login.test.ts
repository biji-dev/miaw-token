import { afterEach, describe, expect, it, vi } from 'vitest';
import { pollForSessionCookie } from './chatgpt-web-login.js';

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
});
