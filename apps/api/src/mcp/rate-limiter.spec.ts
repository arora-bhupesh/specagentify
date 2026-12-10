import { FixedWindowLimiter } from './rate-limiter';

describe('FixedWindowLimiter', () => {
  it('allows up to the limit per window, then reports the wait', () => {
    let now = 1_000;
    const limiter = new FixedWindowLimiter(60_000, 100, () => now);
    expect(limiter.hit('k', 2)).toBeUndefined();
    expect(limiter.hit('k', 2)).toBeUndefined();
    now += 10_000;
    expect(limiter.hit('k', 2)).toBe(50_000);
    expect(limiter.hit('other', 2)).toBeUndefined();
    now += 50_000;
    expect(limiter.hit('k', 2)).toBeUndefined();
  });

  it('sweeps expired windows when the map grows', () => {
    let now = 0;
    const limiter = new FixedWindowLimiter(1_000, 3, () => now);
    for (const key of ['a', 'b', 'c']) limiter.hit(key, 1);
    now = 2_000;
    limiter.hit('d', 1);
    expect(limiter.size).toBe(1);
  });
});
