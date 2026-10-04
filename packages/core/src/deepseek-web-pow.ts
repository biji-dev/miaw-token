/**
 * DeepSeek web proof-of-work (Baxia PoW) — challenge plumbing plus the
 * default swappable solver.
 *
 * Before each protected request chat.deepseek.com hands out a challenge
 * `{algorithm: "DeepSeekHashV1", challenge, salt, difficulty, expire_at,
 * signature}` (per docs/en/pow.md of boykopovar/aiodeepseek and the
 * TQZHR/deepseek2api port). The solver searches nonce in `0..difficulty`
 * for the one whose digest matches the full challenge hash:
 *
 *   DeepSeekHashV1(salt + "_" + expire_at + "_" + nonce) === challenge
 *
 * where DeepSeekHashV1 is Keccak-256 with the SHA3-256 domain separator
 * (0x06) whose permutation runs 23 rounds driven by the round constants
 * RC[1..23] — the standard table with its first entry dropped. The
 * found nonce is packed with the challenge fields into JSON, base64
 * encoded, and sent as the `X-Ds-Pow-Response` header.
 *
 * The scheme has rotated at least once historically, so the solver lives
 * behind the `DeepseekPowSolver` interface: a rotation swaps this module
 * (or injects an alternative via AggregatorOptions.deepseekWebPowSolver)
 * without touching the provider. The solver is self-verifying by
 * construction — it only returns when the digest actually matches, so a
 * wrong hash implementation surfaces as `DeepseekWebPowUnsolvedError`
 * rather than a rejected request.
 */

export interface DeepseekPowChallenge {
  algorithm?: string;
  challenge: string;
  salt: string;
  difficulty: number;
  expire_at?: number | string;
  expireAt?: number | string;
  signature?: string;
}

export interface DeepseekPowAnswer {
  algorithm: string;
  challenge: string;
  salt: string;
  answer: number;
  signature: string;
  target_path: string;
}

export interface DeepseekPowSolver {
  solve(challenge: DeepseekPowChallenge, targetPath: string): DeepseekPowAnswer;
}

const DEFAULT_ALGORITHM = 'DeepSeekHashV1';
/** Matches pow-utils.js of TQZHR/deepseek2api: challenges expire_ms > now + 30s stay usable. */
export const POW_CHALLENGE_SAFETY_WINDOW_MS = 30_000;
/** Timestamps below this are seconds, above it (or equal) milliseconds. */
const SECONDS_TIMESTAMP_LIMIT = 100_000_000_000;

export class DeepseekWebPowUnsolvedError extends Error {
  constructor(challenge: DeepseekPowChallenge, tried: number) {
    super(
      `DeepSeek PoW not solved within the difficulty limit (${tried} nonces tried): ` +
        'the hash scheme likely rotated. Swap or update the deepseek-web PoW solver module ' +
        '(see docs/DEEPSEEK-WEB-GUIDE.md).'
    );
    this.name = 'DeepseekWebPowUnsolvedError';
  }
}

/** Coerces an expire_at value (seconds or milliseconds) to epoch milliseconds; 0 when unusable. */
export function resolveDeepseekPowExpireAtMs(value: unknown): number {
  const numeric = typeof value === 'string' ? Number(value) : (value as number);
  if (typeof numeric !== 'number' || !Number.isFinite(numeric) || numeric <= 0) {
    return 0;
  }
  return numeric < SECONDS_TIMESTAMP_LIMIT ? numeric * 1_000 : numeric;
}

export function getDeepseekPowChallengeExpireAtMs(challenge: DeepseekPowChallenge): number {
  return resolveDeepseekPowExpireAtMs(challenge.expire_at ?? challenge.expireAt);
}

export function isDeepseekPowChallengeFresh(
  challenge: DeepseekPowChallenge,
  now: number,
  safetyWindowMs: number = POW_CHALLENGE_SAFETY_WINDOW_MS
): boolean {
  const expireAtMs = getDeepseekPowChallengeExpireAtMs(challenge);
  if (expireAtMs <= 0 || !Number.isFinite(now)) {
    return false;
  }
  const safetyMs = Math.max(safetyWindowMs, 0);
  return expireAtMs > now + safetyMs;
}

export function encodeDeepseekPowResponse(answer: DeepseekPowAnswer): string {
  return Buffer.from(JSON.stringify(answer), 'utf8').toString('base64');
}

export function decodeDeepseekPowResponse(value: string): DeepseekPowAnswer | undefined {
  try {
    const parsed = JSON.parse(Buffer.from(value, 'base64').toString('utf8')) as Partial<
      DeepseekPowAnswer
    >;
    if (
      typeof parsed.challenge === 'string' &&
      typeof parsed.salt === 'string' &&
      typeof parsed.answer === 'number'
    ) {
      return parsed as DeepseekPowAnswer;
    }
    return undefined;
  } catch {
    return undefined;
  }
}

/**
 * Default solver: the DeepSeekHashV1 port above. `maxDifficulty` guards
 * against a hostile/broken challenge asking for unbounded work.
 */
export function createKeccakDeepseekPowSolver(options: { maxDifficulty?: number } = {}): DeepseekPowSolver {
  const maxDifficulty = options.maxDifficulty ?? 2_000_000;
  return {
    solve(challenge: DeepseekPowChallenge, targetPath: string): DeepseekPowAnswer {
      if (
        typeof challenge.challenge !== 'string' ||
        challenge.challenge.length === 0 ||
        typeof challenge.salt !== 'string' ||
        typeof challenge.difficulty !== 'number' ||
        !Number.isFinite(challenge.difficulty)
      ) {
        throw new Error(
          'DeepSeek PoW challenge is malformed (challenge/salt/difficulty missing); ' +
            'the scheme likely rotated. See docs/DEEPSEEK-WEB-GUIDE.md.'
        );
      }
      const difficulty = Math.min(Math.floor(challenge.difficulty), maxDifficulty);
      const expireAt = challenge.expire_at ?? challenge.expireAt;
      const prefix = `${challenge.salt}_${expireAt ?? ''}_`;
      const target = normalizeChallengeHex(challenge.challenge);
      if (!target) {
        throw new Error(
          'DeepSeek PoW challenge hash is not a hex digest; the scheme likely rotated. ' +
            'See docs/DEEPSEEK-WEB-GUIDE.md.'
        );
      }
      for (let nonce = 0; nonce <= difficulty; nonce += 1) {
        const digest = deepseekHashV1(`${prefix}${nonce}`);
        if (digest === target) {
          return {
            algorithm: challenge.algorithm ?? DEFAULT_ALGORITHM,
            challenge: challenge.challenge,
            salt: challenge.salt,
            answer: nonce,
            signature: challenge.signature ?? '',
            target_path: targetPath
          };
        }
      }
      throw new DeepseekWebPowUnsolvedError(challenge, difficulty + 1);
    }
  };
}

function normalizeChallengeHex(value: string): string | undefined {
  const stripped = value.trim().replace(/^0x/, '').toLowerCase();
  return /^[0-9a-f]{64}$/.test(stripped) ? stripped : undefined;
}

// ---------------------------------------------------------------------------
// Keccak-256 with a configurable permutation round count.
//
// DeepSeekHashV1 is Keccak-256 (original Keccak multi-rate padding) with 23
// permutation rounds instead of 24. The permutation below is the standard
// Keccak-f[1600]; it validates against the public Keccak-256 and SHA3-256
// test vectors (24 rounds, domain separator 0x01 / 0x06) in the colocated
// test file, which pins the round-reduction to the single DeepSeek delta.
// ---------------------------------------------------------------------------

const KECCAK_256_RATE_BYTES = 136; // 1088-bit rate, 512-bit capacity
const KECCAK_256_DIGEST_BYTES = 32;
/** Original Keccak padding (pre-SHA3); DeepSeekHashV1 and Ethereum keccak256 both use it. */
const KECCAK_DOMAIN_BYTE = 0x01;
/** SHA3-256 domain separator, only used by the test-vector cross-check. */
const SHA3_DOMAIN_BYTE = 0x06;
const DEEPSEEK_HASH_V1_ROUNDS = 23;

const ROUND_CONSTANTS: Array<[number, number]> = [
  [0x00000001, 0x00000000],
  [0x00008082, 0x00000000],
  [0x0000808a, 0x80000000],
  [0x80008000, 0x80000000],
  [0x0000808b, 0x00000000],
  [0x80000001, 0x00000000],
  [0x80008081, 0x80000000],
  [0x00008009, 0x80000000],
  [0x0000008a, 0x00000000],
  [0x00000088, 0x00000000],
  [0x80008009, 0x00000000],
  [0x8000000a, 0x00000000],
  [0x8000808b, 0x00000000],
  [0x0000008b, 0x80000000],
  [0x00008089, 0x80000000],
  [0x00008003, 0x80000000],
  [0x00008002, 0x80000000],
  [0x00000080, 0x80000000],
  [0x0000800a, 0x00000000],
  [0x8000000a, 0x80000000],
  [0x80008081, 0x80000000],
  [0x00008080, 0x80000000],
  [0x80000001, 0x00000000],
  [0x80008008, 0x80000000]
];

/**
 * Rho+Pi walked as the single 24-lane cycle starting at lane 1: element i
 * is the rotation applied to the value being moved INTO PI_LANES[i].
 * Derived from the canonical generation rule T(i) = i(i+1)/2 mod 64 (i =
 * 1..24) along the cycle, which reproduces the FIPS 202 offset table.
 */
const RHO_CYCLE = [
  1, 3, 6, 10, 15, 21, 28, 36, 45, 55, 2, 14, 27, 41, 56, 8, 25, 43, 62, 18, 39, 61, 20, 44
];

const PI_LANES = [
  10, 7, 11, 17, 18, 3, 5, 16, 8, 21, 24, 4, 15, 23, 19, 13, 12, 2, 20, 14, 22, 9, 6, 1
];

/**
 * DeepSeekHashV1: a Keccak-256 sponge with the SHA3-256 domain separator
 * (0x06) whose permutation runs 23 rounds driven by the round constants
 * RC[1..23] — the standard table with the first entry dropped. Identified
 * from the site's own sha3_wasm_bg WASM (its data section embeds exactly
 * the 23 constants RC[1..23]) and verified against the wasm's digest
 * output for browser-solved live challenges.
 */
export function deepseekHashV1(input: string | Uint8Array): string {
  return keccak256Hex(input, DEEPSEEK_HASH_V1_ROUNDS, SHA3_DOMAIN_BYTE, 1);
}

/** Standard Keccak-256 (24 rounds, original padding) — exported for the test-vector cross-check. */
export function keccak256(input: string | Uint8Array): string {
  return keccak256Hex(input, 24, KECCAK_DOMAIN_BYTE);
}

/** SHA3-256 (24 rounds, 0x06 domain) — exported for the test-vector cross-check. */
export function sha3_256(input: string | Uint8Array): string {
  return keccak256Hex(input, 24, SHA3_DOMAIN_BYTE);
}

function keccak256Hex(
  input: string | Uint8Array,
  rounds: number,
  domainByte: number,
  rcOffset = 0
): string {
  const bytes = typeof input === 'string' ? new TextEncoder().encode(input) : input;
  // 25 lanes × (lo, hi) 32-bit words.
  const state = new Uint32Array(50);
  const rate = KECCAK_256_RATE_BYTES;

  const blockCount = Math.floor(bytes.length / rate);
  for (let block = 0; block <= blockCount; block += 1) {
    const start = block * rate;
    if (start >= bytes.length && block > 0) {
      break;
    }
    const padded = new Uint8Array(rate);
    const length = Math.min(bytes.length - start, rate);
    padded.set(bytes.subarray(start, start + length));
    padded[length] |= domainByte;
    padded[rate - 1] |= 0x80;
    xorBlock(state, padded);
    keccakF1600(state, rounds, rcOffset);
  }

  const digest = new Uint8Array(KECCAK_256_DIGEST_BYTES);
  for (let lane = 0; lane < KECCAK_256_DIGEST_BYTES / 8; lane += 1) {
    const lo = state[lane * 2];
    const hi = state[lane * 2 + 1];
    writeUint32LE(digest, lane * 8, lo);
    writeUint32LE(digest, lane * 8 + 4, hi);
  }
  return bytesToHex(digest);
}

function xorBlock(state: Uint32Array, block: Uint8Array): void {
  for (let lane = 0; lane < block.length / 8; lane += 1) {
    const offset = lane * 8;
    state[lane * 2] ^=
      block[offset] | (block[offset + 1] << 8) | (block[offset + 2] << 16) | (block[offset + 3] << 24);
    state[lane * 2 + 1] ^=
      block[offset + 4] |
      (block[offset + 5] << 8) |
      (block[offset + 6] << 16) |
      (block[offset + 7] << 24);
  }
}

function writeUint32LE(target: Uint8Array, offset: number, value: number): void {
  target[offset] = value & 0xff;
  target[offset + 1] = (value >>> 8) & 0xff;
  target[offset + 2] = (value >>> 16) & 0xff;
  target[offset + 3] = (value >>> 24) & 0xff;
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (const byte of bytes) {
    hex += byte.toString(16).padStart(2, '0');
  }
  return hex;
}

/**
 * Keccak-f[1600] permutation over 25 64-bit lanes stored as lo/hi 32-bit
 * word pairs. In-place; `rounds` selects how many of the 24 round
 * constants are applied and `rcOffset` which slice of the standard table
 * starts the iota sequence (DeepSeek drops the first entry: 23 rounds,
 * offset 1).
 */
export function keccakF1600(state: Uint32Array, rounds: number, rcOffset = 0): void {
  const bcLo = new Array<number>(5);
  const bcHi = new Array<number>(5);
  const tLo = new Array<number>(25);
  const tHi = new Array<number>(25);

  for (let round = 0; round < rounds; round += 1) {
    // Theta
    for (let x = 0; x < 5; x += 1) {
      bcLo[x] =
        state[x * 2] ^ state[(x + 5) * 2] ^ state[(x + 10) * 2] ^ state[(x + 15) * 2] ^ state[(x + 20) * 2];
      bcHi[x] =
        state[x * 2 + 1] ^
        state[(x + 5) * 2 + 1] ^
        state[(x + 10) * 2 + 1] ^
        state[(x + 15) * 2 + 1] ^
        state[(x + 20) * 2 + 1];
    }
    for (let x = 0; x < 5; x += 1) {
      const rotLo = bcLo[(x + 1) % 5];
      const rotHi = bcHi[(x + 1) % 5];
      // 64-bit rotate-left-by-1: the carry crosses the 32-bit word boundary.
      const dLo = bcLo[(x + 4) % 5] ^ ((rotLo << 1) | (rotHi >>> 31));
      const dHi = bcHi[(x + 4) % 5] ^ ((rotHi << 1) | (rotLo >>> 31));
      for (let y = 0; y < 25; y += 5) {
        state[(y + x) * 2] ^= dLo;
        state[(y + x) * 2 + 1] ^= dHi;
      }
    }

    // Rho + Pi
    let srcLo = state[1 * 2];
    let srcHi = state[1 * 2 + 1];
    for (let x = 0; x < 24; x += 1) {
      const target = PI_LANES[x];
      const nextLo = state[target * 2];
      const nextHi = state[target * 2 + 1];
      rotateInto(state, target, srcLo, srcHi, RHO_CYCLE[x]);
      srcLo = nextLo;
      srcHi = nextHi;
    }

    // Chi
    for (let y = 0; y < 25; y += 5) {
      for (let x = 0; x < 5; x += 1) {
        tLo[x] = state[(y + x) * 2];
        tHi[x] = state[(y + x) * 2 + 1];
      }
      for (let x = 0; x < 5; x += 1) {
        // A[x] = B[x] ^ ((~B[x+1]) & B[x+2]); t holds the B row, state still A.
        const nLo = ~tLo[(x + 1) % 5] & tLo[(x + 2) % 5];
        const nHi = ~tHi[(x + 1) % 5] & tHi[(x + 2) % 5];
        state[(y + x) * 2] ^= nLo;
        state[(y + x) * 2 + 1] ^= nHi;
      }
    }

    // Iota
    state[0] ^= ROUND_CONSTANTS[round + rcOffset][0];
    state[1] ^= ROUND_CONSTANTS[round + rcOffset][1];
  }
}

/** Rotates the 64-bit (lo, hi) lane by `shift` bits and stores it into `state[target]`. */
function rotateInto(
  state: Uint32Array,
  target: number,
  lo: number,
  hi: number,
  shift: number
): void {
  let nLo: number;
  let nHi: number;
  if (shift === 0) {
    nLo = lo;
    nHi = hi;
  } else if (shift < 32) {
    nLo = (lo << shift) | (hi >>> (32 - shift));
    nHi = (hi << shift) | (lo >>> (32 - shift));
  } else {
    const s = shift - 32;
    if (s === 0) {
      nLo = hi;
      nHi = lo;
    } else {
      nLo = (hi << s) | (lo >>> (32 - s));
      nHi = (lo << s) | (hi >>> (32 - s));
    }
  }
  state[target * 2] = nLo | 0;
  state[target * 2 + 1] = nHi | 0;
}
