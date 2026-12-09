import { Bulkhead, CircuitBreaker, parseRetryAfter, retryDelay } from './resilience';

describe('retry timing', () => {
  it('parses Retry-After seconds and dates', () => {
    expect(parseRetryAfter('3')).toBe(3000);
    expect(parseRetryAfter(new Date(10_000).toUTCString(), 4_000)).toBe(6_000);
    expect(parseRetryAfter('soon')).toBeUndefined();
    expect(parseRetryAfter(undefined)).toBeUndefined();
  });

  it('backs off exponentially, caps Retry-After and respects the deadline', () => {
    expect(retryDelay(1, undefined, 10_000, () => 0)).toBe(200);
    expect(retryDelay(2, undefined, 10_000, () => 0)).toBe(400);
    expect(retryDelay(1, 60_000, 10_000)).toBe(5_000);
    expect(retryDelay(1, 5_000, 3_000)).toBeUndefined();
  });
});

describe('CircuitBreaker', () => {
  it('opens after consecutive failures, then lets one probe through', () => {
    let now = 0;
    const breaker = new CircuitBreaker(3, 30_000, 10, () => now);
    for (let i = 0; i < 3; i++) {
      expect(breaker.check('a')).toBeUndefined();
      breaker.record('a', true);
    }
    expect(breaker.check('a')).toBe(30_000);
    expect(breaker.check('b')).toBeUndefined();
    now = 30_001;
    expect(breaker.check('a')).toBeUndefined(); // the probe
    expect(breaker.check('a')).toBe(1_000); // others wait for it
    breaker.record('a', false);
    expect(breaker.check('a')).toBeUndefined();
  });

  it('a success resets the count', () => {
    const breaker = new CircuitBreaker(2, 30_000);
    breaker.record('a', true);
    breaker.record('a', false);
    breaker.record('a', true);
    expect(breaker.check('a')).toBeUndefined();
  });
});

describe('Bulkhead', () => {
  it('refuses beyond the limit and frees slots once', () => {
    const bulkhead = new Bulkhead();
    const first = bulkhead.tryAcquire('p', 2)!;
    const second = bulkhead.tryAcquire('p', 2)!;
    expect(bulkhead.tryAcquire('p', 2)).toBeUndefined();
    first();
    first();
    expect(bulkhead.tryAcquire('p', 2)).toBeDefined();
    second();
  });
});
