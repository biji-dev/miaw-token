import { describe, expect, it } from 'vitest';
import {
  MINIMAX_WEB_QUERY_ORDER,
  buildMinimaxWebQueryPairs,
  minimaxWebClockMs,
  signMinimaxWebRequest
} from './minimax-web-signature.js';

/**
 * Golden vectors pin the clean-room-derived recipe (docs/MINIMAX-WEB-
 * RESEARCH.md): the recipe was byte-verified against live captured traffic
 * and live-proven with fresh signatures on 2026-10-05. If the site rotates
 * its bundle, these vectors change together with the module — they exist
 * to make accidental recipe drift visible, never to bless a wrong recipe.
 */

const FIXED_NOW = () => 1_791_212_345_987; // deliberately not second-aligned
const FINGERPRINT: Record<string, string> = {
  timezone_offset: '25200',
  uuid: '11111111-2222-3333-4444-555555555555',
  device_id: '12345678',
  os_name: 'macOS',
  device_memory: '16',
  cpu_core_num: '10',
  browser_language: 'en-US',
  browser_platform: 'MacIntel',
  user_id: '445281245298540549',
  screen_width: '1280',
  screen_height: '720'
};
const BASE_INPUT = {
  origin: 'https://agent.minimax.io',
  headerToken: 'header.jwt.value',
  queryToken: 'query.jwt.value',
  fingerprint: FINGERPRINT,
  now: FIXED_NOW
} as const;

describe('minimaxWebClockMs', () => {
  it('floors to the second like Date.parse(new Date().toString()) — the bundle semantics', () => {
    // The site reads its clock through a string with second precision, so
    // every unix param ends in 000; raw Date.now() would break yy.
    expect(minimaxWebClockMs(FIXED_NOW)).toBe(1_791_212_345_000);
  });
});

describe('buildMinimaxWebQueryPairs', () => {
  it('emits params in the fixed wire order with client and region for cloud', () => {
    const { signed, sent } = buildMinimaxWebQueryPairs({
      unixMs: 1_791_212_345_000,
      queryToken: 'query.jwt.value',
      fingerprint: FINGERPRINT,
      family: 'cloud'
    });
    expect(signed.map(([key]) => key)).toEqual([
      'device_platform', 'biz_id', 'app_id', 'version_code', 'unix', 'timezone_offset',
      'sys_language', 'lang', 'uuid', 'device_id', 'os_name', 'browser_name',
      'device_memory', 'cpu_core_num', 'browser_language', 'browser_platform',
      'user_id', 'op_ticket', 'screen_width', 'screen_height', 'token', 'client', 'region'
    ]);
    expect(sent.map(([key]) => key)).not.toContain('op_ticket');
    expect(MINIMAX_WEB_QUERY_ORDER).toContain('op_ticket');
  });

  it('signs op_ticket=undefined but omits it from the sent URL (the asymmetry trap)', () => {
    const { signed, sent } = buildMinimaxWebQueryPairs({
      unixMs: 0,
      queryToken: 'query.jwt.value',
      family: 'cloud'
    });
    expect(signed.find(([key]) => key === 'op_ticket')).toEqual(['op_ticket', 'undefined']);
    expect(sent.find(([key]) => key === 'op_ticket')).toBeUndefined();
  });

  it('keeps a real op_ticket in both strings when the account has one', () => {
    const { signed, sent } = buildMinimaxWebQueryPairs({
      unixMs: 0,
      queryToken: 'query.jwt.value',
      fingerprint: { op_ticket: 'ticket-value' },
      family: 'cloud'
    });
    expect(signed.find(([key]) => key === 'op_ticket')).toEqual(['op_ticket', 'ticket-value']);
    expect(sent.find(([key]) => key === 'op_ticket')).toEqual(['op_ticket', 'ticket-value']);
  });

  it('drops region for the account family (/v1/api, /matrix)', () => {
    const { signed } = buildMinimaxWebQueryPairs({
      unixMs: 0,
      queryToken: 'query.jwt.value',
      family: 'account'
    });
    expect(signed.map(([key]) => key)).not.toContain('region');
  });

  it('defaults user_id to 0 until realUserID is known (never drops it)', () => {
    const { signed } = buildMinimaxWebQueryPairs({
      unixMs: 0,
      queryToken: 'query.jwt.value',
      family: 'account'
    });
    expect(signed.find(([key]) => key === 'user_id')).toEqual(['user_id', '0']);
  });
});

describe('signMinimaxWebRequest golden vectors', () => {
  it('signs the SSE message POST (absolute URL, double-encoded body)', () => {
    const signed = signMinimaxWebRequest({
      ...BASE_INPUT,
      origin: 'https://agent-stream.minimax.io',
      path: '/minimax-cloud/api/v1/session/42/message',
      method: 'POST',
      bodyString: JSON.stringify({ content: 'Say "miaw"', turn_id: 'uuid-1', worktreeMode: false }),
      family: 'sse'
    });
    expect(signed.unixMs).toBe(1_791_212_345_000);
    expect(signed.headers).toEqual({
      token: 'header.jwt.value',
      'x-timestamp': '1791212345',
      'x-signature': 'a3ae09f1425bc50442e2f78205f7e51f',
      yy: 'd830057f5e01007329440b5180bfe8e4'
    });
    expect(signed.url).toBe(
      'https://agent-stream.minimax.io/minimax-cloud/api/v1/session/42/message' +
        '?device_platform=web&biz_id=3&app_id=3001&version_code=22201&unix=1791212345000' +
        '&timezone_offset=25200&sys_language=en&lang=en&uuid=11111111-2222-3333-4444-555555555555' +
        '&device_id=12345678&os_name=macOS&browser_name=Chrome&device_memory=16&cpu_core_num=10' +
        '&browser_language=en-US&browser_platform=MacIntel&user_id=445281245298540549' +
        '&screen_width=1280&screen_height=720&token=query.jwt.value&client=web&region=en'
    );
    expect(signed.url).not.toContain('op_ticket');
  });

  it('signs a cloud POST (relative URL inside yy)', () => {
    const signed = signMinimaxWebRequest({
      ...BASE_INPUT,
      path: '/minimax-cloud/api/v1/agent/111/session',
      method: 'POST',
      bodyString: '{"model":{}}',
      family: 'cloud'
    });
    expect(signed.headers).toEqual({
      token: 'header.jwt.value',
      'x-timestamp': '1791212345',
      'x-signature': '176408c262e41448a98fb48fabe16594',
      yy: '81d1916e0c963301f51eb058f792ebad'
    });
  });

  it('signs an empty-body account POST with {} as the yy body', () => {
    const signed = signMinimaxWebRequest({
      ...BASE_INPUT,
      path: '/v1/api/user/renewal',
      method: 'POST',
      family: 'account'
    });
    expect(signed.url).not.toContain('region=');
    expect(signed.headers).toEqual({
      token: 'header.jwt.value',
      'x-timestamp': '1791212345',
      'x-signature': '4f4a1c663e63594a456e7271a44849a1',
      yy: '7dd2501151af31b7fa9508cac4453d96'
    });
  });

  it('rides extra path params FIRST in the query (agent list limit)', () => {
    const signed = signMinimaxWebRequest({
      ...BASE_INPUT,
      path: '/minimax-cloud/api/v1/agent',
      method: 'GET',
      family: 'cloud',
      extraParams: [['limit', '20']]
    });
    expect(signed.url.startsWith('https://agent.minimax.io/minimax-cloud/api/v1/agent?limit=20&device_platform=web')).toBe(
      true
    );
  });
});
