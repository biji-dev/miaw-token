import { describe, expect, it } from 'vitest';
import { resolveChatgptWebUserAgent } from './chatgpt-web-agent.js';

/**
 * 2026-10-24 drift pin: chatgpt.com's Cloudflare challenges the headless
 * Chrome UA (cf-mitigated: challenge on /api/auth/* and the parked page),
 * and the seeded cf_clearance is bound to the UA it was earned under — the
 * resident browser must present the session jar's captured user agent.
 */
describe('resolveChatgptWebUserAgent', () => {
  it('pins to the session jar user agent by default', () => {
    expect(
      resolveChatgptWebUserAgent(
        { session: { sessionToken: 's', userAgent: 'Mozilla/5.0 … Chrome/155.0.8059.85 Safari/537.36' } },
        {}
      )
    ).toBe('Mozilla/5.0 … Chrome/155.0.8059.85 Safari/537.36');
  });

  it('prefers the explicit option, then the env override', () => {
    const session = { sessionToken: 's', userAgent: 'session-ua' };
    expect(resolveChatgptWebUserAgent({ userAgent: 'option-ua', session }, {})).toBe('option-ua');
    expect(resolveChatgptWebUserAgent({ session }, { CHATGPT_WEB_USER_AGENT: 'env-ua' })).toBe(
      'env-ua'
    );
    expect(resolveChatgptWebUserAgent({ userAgent: 'option-ua', session }, {
      CHATGPT_WEB_USER_AGENT: 'env-ua'
    })).toBe('option-ua');
  });

  it('returns undefined for profile-only logins so the natural UA is kept', () => {
    expect(resolveChatgptWebUserAgent({}, {})).toBeUndefined();
    expect(
      resolveChatgptWebUserAgent({ session: { sessionToken: 's', userAgent: '  ' } }, {})
    ).toBeUndefined();
  });
});
