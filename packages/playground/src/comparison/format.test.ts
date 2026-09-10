import { describe, expect, it } from 'vitest';
import { formatDuration, formatElapsed, formatTokens, formatTokensPerSecond } from './format';

describe('formatDuration', () => {
  it('renders sub-second durations in ms', () => {
    expect(formatDuration(120)).toBe('120 ms');
    expect(formatDuration(999.6)).toBe('1000 ms');
  });

  it('renders seconds with two decimals', () => {
    expect(formatDuration(1234)).toBe('1.23 s');
    expect(formatDuration(59_999)).toBe('60.00 s');
  });

  it('renders minutes and seconds', () => {
    expect(formatDuration(83_000)).toBe('1m 23s');
    expect(formatDuration(120_500)).toBe('2m 1s');
  });

  it('renders missing or invalid durations as a dash', () => {
    expect(formatDuration(undefined)).toBe('—');
    expect(formatDuration(Number.NaN)).toBe('—');
  });
});

describe('formatElapsed', () => {
  it('keeps live counters coarse', () => {
    expect(formatElapsed(450)).toBe('450 ms');
    expect(formatElapsed(2450)).toBe('2.5 s');
    expect(formatElapsed(125_000)).toBe('125.0 s');
  });
});

describe('formatTokens', () => {
  it('renders token counts with separators', () => {
    expect(formatTokens(1234)).toBe('1,234');
  });

  it('renders missing counts as a dash', () => {
    expect(formatTokens(undefined)).toBe('—');
  });
});

describe('formatTokensPerSecond', () => {
  it('divides output tokens by elapsed seconds', () => {
    expect(formatTokensPerSecond(250, 2000)).toBe('125.0 tok/s');
  });

  it('renders a dash without usable inputs', () => {
    expect(formatTokensPerSecond(undefined, 2000)).toBe('—');
    expect(formatTokensPerSecond(250, undefined)).toBe('—');
    expect(formatTokensPerSecond(250, 0)).toBe('—');
  });
});
