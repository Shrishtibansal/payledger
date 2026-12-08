import { MAX_ATTEMPTS, nextRetryDelayMs, RETRY_DELAYS_MS } from './retry-schedule';

describe('webhook retry schedule', () => {
  it('has 7 retries after the first attempt', () => {
    expect(MAX_ATTEMPTS).toBe(8);
    expect(RETRY_DELAYS_MS.map((d) => d / 1000)).toEqual([10, 60, 300, 1800, 7200, 21600, 86400]);
  });

  it('stays within ±20 % jitter for every retry', () => {
    RETRY_DELAYS_MS.forEach((base, i) => {
      const attempt = i + 1;
      expect(nextRetryDelayMs(attempt, () => 0)).toBe(Math.round(base * 0.8));
      expect(nextRetryDelayMs(attempt, () => 0.999999)).toBeLessThanOrEqual(Math.round(base * 1.2));
      for (let k = 0; k < 50; k++) {
        const d = nextRetryDelayMs(attempt)!;
        expect(d).toBeGreaterThanOrEqual(base * 0.8);
        expect(d).toBeLessThanOrEqual(base * 1.2);
      }
    });
  });

  it('gives up after the 8th failed attempt', () => {
    expect(nextRetryDelayMs(8)).toBeNull();
    expect(nextRetryDelayMs(0)).toBeNull();
  });
});
