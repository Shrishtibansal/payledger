import { FixedWindowRateLimiter } from './rate-limiter';

describe('FixedWindowRateLimiter', () => {
  it('allows `limit` requests per window, then refuses until the window resets', () => {
    let now = 1_000_000;
    const limiter = new FixedWindowRateLimiter(3, 60_000, () => now);

    expect([1, 2, 3].map(() => limiter.hit('k').allowed)).toEqual([true, true, true]);
    const refused = limiter.hit('k');
    expect(refused).toMatchObject({ allowed: false, remaining: 0, resetInSeconds: 60 });

    now += 59_000;
    expect(limiter.hit('k')).toMatchObject({ allowed: false, resetInSeconds: 1 });
    now += 1_000;
    expect(limiter.hit('k')).toMatchObject({ allowed: true, remaining: 2 });
  });

  it('counts each key separately', () => {
    const limiter = new FixedWindowRateLimiter(1);
    expect(limiter.hit('a').allowed).toBe(true);
    expect(limiter.hit('b').allowed).toBe(true);
    expect(limiter.hit('a').allowed).toBe(false);
  });
});
