/** Safe methods: the only ones retried automatically. */
export const RETRYABLE_METHODS = new Set(['GET', 'HEAD', 'OPTIONS']);
const RETRYABLE_STATUSES = new Set([429, 502, 503, 504]);
export const MAX_RETRIES = 2;
const BASE_BACKOFF_MS = 200;
const MAX_RETRY_AFTER_MS = 5_000;

export function isRetryableStatus(status: number): boolean {
  return RETRYABLE_STATUSES.has(status);
}

/** `Retry-After` in seconds or as an HTTP date, in ms; undefined if absent/invalid. */
export function parseRetryAfter(
  value: string | string[] | undefined,
  now = Date.now(),
): number | undefined {
  const raw = (Array.isArray(value) ? value[0] : value)?.trim();
  if (!raw) return undefined;
  if (/^\d+$/.test(raw)) return Number(raw) * 1000;
  const at = Date.parse(raw);
  return Number.isNaN(at) ? undefined : Math.max(0, at - now);
}

/**
 * How long to wait before retry `attempt` (1-based), or undefined when the
 * wait would not fit in the time left before the call's deadline.
 */
export function retryDelay(
  attempt: number,
  retryAfterMs: number | undefined,
  remainingMs: number,
  random: () => number = Math.random,
): number | undefined {
  const backoff = BASE_BACKOFF_MS * 2 ** (attempt - 1);
  const delay =
    retryAfterMs !== undefined
      ? Math.min(retryAfterMs, MAX_RETRY_AFTER_MS)
      : backoff + Math.floor(random() * backoff);
  // Leave room for the retried request itself.
  return delay + 250 < remainingMs ? delay : undefined;
}

type BreakerState = { failures: number; openUntil: number; probing: boolean };

/**
 * Per (project, upstream origin) circuit breaker. Opens after 5 consecutive
 * failed calls (network errors, timeouts, 502/503/504; never 4xx or 500) for
 * 30 s, then lets one probe through. In-process: each API instance keeps its
 * own view.
 */
export class CircuitBreaker {
  private readonly states = new Map<string, BreakerState>();

  constructor(
    private readonly threshold = 5,
    private readonly openMs = 30_000,
    private readonly maxEntries = 1_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** `undefined` = go ahead; otherwise ms until the next attempt may pass. */
  check(key: string): number | undefined {
    const state = this.states.get(key);
    if (!state || state.openUntil === 0) return undefined;
    const wait = state.openUntil - this.now();
    if (wait > 0) return wait;
    if (state.probing) return 1_000;
    state.probing = true;
    return undefined;
  }

  record(key: string, failed: boolean): void {
    if (!failed) {
      this.states.delete(key);
      return;
    }
    const state = this.states.get(key) ?? { failures: 0, openUntil: 0, probing: false };
    state.failures += 1;
    state.probing = false;
    if (state.failures >= this.threshold) state.openUntil = this.now() + this.openMs;
    this.states.delete(key);
    this.states.set(key, state);
    if (this.states.size > this.maxEntries) {
      const oldest = this.states.keys().next().value;
      if (oldest !== undefined) this.states.delete(oldest);
    }
  }
}

/** Counts in-flight calls per key; no queueing (callers get RATE_LIMITED). */
export class Bulkhead {
  private readonly inFlight = new Map<string, number>();

  tryAcquire(key: string, limit: number): (() => void) | undefined {
    const current = this.inFlight.get(key) ?? 0;
    if (current >= limit) return undefined;
    this.inFlight.set(key, current + 1);
    let released = false;
    return () => {
      if (released) return;
      released = true;
      const left = (this.inFlight.get(key) ?? 1) - 1;
      if (left <= 0) this.inFlight.delete(key);
      else this.inFlight.set(key, left);
    };
  }
}
