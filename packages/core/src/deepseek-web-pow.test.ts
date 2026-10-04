import { describe, expect, it } from 'vitest';
import {
  DeepseekWebPowUnsolvedError,
  createKeccakDeepseekPowSolver,
  decodeDeepseekPowResponse,
  deepseekHashV1,
  encodeDeepseekPowResponse,
  getDeepseekPowChallengeExpireAtMs,
  isDeepseekPowChallengeFresh,
  keccak256,
  sha3_256
} from './deepseek-web-pow.js';

describe('deepseek-web keccak port', () => {
  it('matches the public Keccak-256 test vectors (24 rounds, original padding)', () => {
    // Ethereum keccak256 vectors — pins the permutation independent of the DeepSeek delta.
    expect(keccak256('')).toBe(
      'c5d2460186f7233c927e7db2dcc703c0e500b653ca82273b7bfad8045d85a470'
    );
    expect(keccak256('abc')).toBe(
      '4e03657aea45a94fc7d47ba826c8d667c0d1e6e33a64a036ec44f58fa12d6c45'
    );
  });

  it('matches the public SHA3-256 test vectors (0x06 domain separator)', () => {
    expect(sha3_256('')).toBe(
      'a7ffc6f8bf1ed76651c14756a061d662f580ff4de43b49fa82d80a4b80f8434a'
    );
    expect(sha3_256('abc')).toBe(
      '3a985da74fe225b2045c172d6bd390bd855f086e3e9d525b46bfe24511431532'
    );
  });

  it('matches the DeepSeekHashV1 oracle digests from the live sha3_wasm_bg module', () => {
    // Recorded 2026-10-04 from the site's own wasm (fe-static chat/static/sha3_wasm_bg.7b9ca65ddd.wasm).
    expect(deepseekHashV1('abc')).toBe(
      'f841106c601ce9be9bc38525e90d4178d47f21dd8eb9f238fc55ffaa4ca94506'
    );
    // A browser-solved live pair: digest(salt_expire_at_nonce) === challenge.
    expect(deepseekHashV1('cdc5a2c23ac4816edc71_1791081226056_80895')).toBe(
      'ee733733c509f5fe6121aa9a69ede5ff6936038baba2c7af73bb6a336f7498bd'
    );
    expect(deepseekHashV1('661de57ab2648b5f14c5_1791081248444_105956')).toBe(
      'ccb783e568d9526e461c088f3eaae8ad66c936e358a3272ac9a2bad069f53bad'
    );
  });

  it('produces a 64-hex DeepSeekHashV1 digest that differs from the 24-round keccak', () => {
    const digest = deepseekHashV1('salt_1760000000000_0');
    expect(digest).toMatch(/^[0-9a-f]{64}$/);
    expect(digest).not.toBe(keccak256('salt_1760000000000_0'));
  });

  it('handles multi-block inputs longer than the 136-byte rate', () => {
    const long = 'x'.repeat(300);
    expect(deepseekHashV1(long)).toMatch(/^[0-9a-f]{64}$/);
    expect(deepseekHashV1(long)).not.toBe(deepseekHashV1('x'.repeat(299)));
  });
});

describe('deepseek-web pow solver', () => {
  const solver = createKeccakDeepseekPowSolver();

  function buildChallenge(nonce: number, salt: string, expireAt: number, difficulty: number) {
    return {
      algorithm: 'DeepSeekHashV1' as const,
      challenge: deepseekHashV1(`${salt}_${expireAt}_${nonce}`),
      salt,
      difficulty,
      expire_at: expireAt,
      signature: 'sig-placeholder'
    };
  }

  it('finds the nonce whose DeepSeekHashV1 digest matches the challenge', () => {
    const challenge = buildChallenge(1234, 'unit-salt', 1760000000000, 5000);
    const answer = solver.solve(challenge, '/api/v0/chat/completion');
    expect(answer.answer).toBeGreaterThanOrEqual(0);
    expect(deepseekHashV1(`${challenge.salt}_${challenge.expire_at}_${answer.answer}`)).toBe(
      challenge.challenge
    );
  });

  it('returns the answer payload shaped for the X-Ds-Pow-Response header', () => {
    const challenge = buildChallenge(7, 'unit-salt', 1760000000000, 5000);
    const answer = solver.solve(challenge, '/api/v0/chat/completion');
    expect(answer).toEqual({
      algorithm: 'DeepSeekHashV1',
      challenge: challenge.challenge,
      salt: 'unit-salt',
      answer: answer.answer,
      signature: 'sig-placeholder',
      target_path: '/api/v0/chat/completion'
    });
  });

  it('defaults the algorithm and signature when the challenge omits them', () => {
    const challenge = buildChallenge(7, 'unit-salt', 1760000000000, 5000);
    const answer = solver.solve(
      { challenge: challenge.challenge, salt: 'unit-salt', difficulty: 5000, expire_at: 1760000000000 },
      '/api/v0/chat/completion'
    );
    expect(answer.algorithm).toBe('DeepSeekHashV1');
    expect(answer.signature).toBe('');
  });

  it('accepts a 0x-prefixed challenge digest', () => {
    const challenge = buildChallenge(7, 'unit-salt', 1760000000000, 5000);
    const answer = solver.solve(
      { ...challenge, challenge: `0x${challenge.challenge}` },
      '/api/v0/chat/completion'
    );
    expect(deepseekHashV1(`${challenge.salt}_${challenge.expire_at}_${answer.answer}`)).toBe(
      challenge.challenge
    );
  });

  it('uses the camelCase expireAt alias in the hashed prefix', () => {
    const digest = deepseekHashV1(`unit-salt_1760000000000_7`);
    const answer = solver.solve(
      { challenge: digest, salt: 'unit-salt', difficulty: 5000, expireAt: 1760000000000 },
      '/api/v0/chat/completion'
    );
    expect(answer.answer).toBe(7);
  });

  it('throws an honest unsolved error when no nonce matches within the difficulty', () => {
    expect(() =>
      solver.solve(
        { challenge: 'ff'.repeat(32), salt: 'unit-salt', difficulty: 8, expire_at: 1760000000000 },
        '/api/v0/chat/completion'
      )
    ).toThrow(DeepseekWebPowUnsolvedError);
  });

  it('rejects malformed challenges instead of hashing garbage', () => {
    expect(() =>
      solver.solve({ challenge: 'zz', salt: 's', difficulty: 5 }, '/api/v0/chat/completion')
    ).toThrow(/not a hex digest/i);
    expect(() =>
      solver.solve({ challenge: 'ff'.repeat(32), salt: 's', difficulty: Number.NaN }, '/p')
    ).toThrow(/malformed/i);
  });

  it('caps work through the maxDifficulty guard', () => {
    const guarded = createKeccakDeepseekPowSolver({ maxDifficulty: 10 });
    expect(() =>
      guarded.solve(
        { challenge: 'ff'.repeat(32), salt: 's', difficulty: 5_000_000, expire_at: 1 },
        '/p'
      )
    ).toThrow(DeepseekWebPowUnsolvedError);
  });
});

describe('deepseek-web pow response encoding', () => {
  it('round-trips a base64-encoded answer', () => {
    const answer = {
      algorithm: 'DeepSeekHashV1',
      challenge: 'ab'.repeat(32),
      salt: 'unit-salt',
      answer: 42,
      signature: 'sig-placeholder',
      target_path: '/api/v0/chat/completion'
    };
    const encoded = encodeDeepseekPowResponse(answer);
    expect(encoded).not.toContain('answer');
    expect(decodeDeepseekPowResponse(encoded)).toEqual(answer);
  });

  it('returns undefined for non-JSON or shapeless values', () => {
    expect(decodeDeepseekPowResponse('bm90IGpzb24=')).toBeUndefined();
    expect(decodeDeepseekPowResponse(Buffer.from('{"nope":1}').toString('base64'))).toBeUndefined();
  });
});

describe('deepseek-web pow challenge freshness', () => {
  it('normalizes second-based expire_at to milliseconds', () => {
    expect(getDeepseekPowChallengeExpireAtMs({ challenge: 'f', salt: 's', difficulty: 1, expire_at: 100 })).toBe(
      100_000
    );
    expect(
      getDeepseekPowChallengeExpireAtMs({ challenge: 'f', salt: 's', difficulty: 1, expire_at: 1760000000000 })
    ).toBe(1_760_000_000_000);
    expect(
      getDeepseekPowChallengeExpireAtMs({ challenge: 'f', salt: 's', difficulty: 1, expireAt: '1760000000000' })
    ).toBe(1_760_000_000_000);
    expect(getDeepseekPowChallengeExpireAtMs({ challenge: 'f', salt: 's', difficulty: 1 })).toBe(0);
  });

  it('treats a challenge as fresh only beyond the 30s safety window', () => {
    const now = 1_760_000_000_000;
    const challenge = { challenge: 'f', salt: 's', difficulty: 1, expire_at: now + 60_000 };
    expect(isDeepseekPowChallengeFresh(challenge, now)).toBe(true);
    expect(isDeepseekPowChallengeFresh({ ...challenge, expire_at: now + 10_000 }, now)).toBe(false);
    expect(isDeepseekPowChallengeFresh(challenge, now + 61_000)).toBe(false);
  });
});
