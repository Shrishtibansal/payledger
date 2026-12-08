/**
 * Retry schedule (Section 8): after a failed attempt, wait 10 s, 1 m, 5 m, 30 m, 2 h, 6 h, 24 h,
 * each ±20 % jitter. The first attempt plus these 7 retries = 8 attempts; after that, `dead`.
 *
 * Jitter spreads retries out, so that when a receiver comes back after an outage it is not hit
 * by every queued delivery in the same second (the "thundering herd").
 */
export const RETRY_DELAYS_MS = [
  10_000,
  60_000,
  5 * 60_000,
  30 * 60_000,
  2 * 3_600_000,
  6 * 3_600_000,
  24 * 3_600_000,
] as const;

export const MAX_ATTEMPTS = RETRY_DELAYS_MS.length + 1;

/**
 * Delay before the next attempt, given how many attempts have now failed (1-based), or null if
 * there are no attempts left. `random` returns [0, 1) and is injectable for tests.
 */
export function nextRetryDelayMs(
  failedAttempts: number,
  random: () => number = Math.random,
): number | null {
  if (failedAttempts < 1 || failedAttempts >= MAX_ATTEMPTS) return null;
  const base = RETRY_DELAYS_MS[failedAttempts - 1];
  const jitter = 0.8 + random() * 0.4; // [0.8, 1.2)
  return Math.round(base * jitter);
}
