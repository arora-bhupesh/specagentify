/** Delay before attempt n+1 after attempt n failed (04 §3: 10 s / 1 m / 10 m). */
const TIERS_MS: readonly number[] = [10_000, 60_000, 600_000];
const LAST_TIER_MS = 600_000;

const MAX_RETRY_AFTER_MS = 60 * 60 * 1000;

/**
 * Tiered backoff with ±20% jitter so a burst of failures doesn't retry in
 * lockstep. An upstream `Retry-After` wins (capped at 1 h).
 */
export function retryDelayMs(
  failedAttempt: number,
  retryAfterMs?: number,
  random: () => number = Math.random,
): number {
  if (retryAfterMs !== undefined && retryAfterMs > 0) {
    return Math.min(retryAfterMs, MAX_RETRY_AFTER_MS);
  }
  const tier = Math.min(Math.max(failedAttempt, 1), TIERS_MS.length) - 1;
  const base = TIERS_MS[tier] ?? LAST_TIER_MS;
  const jitter = 0.8 + random() * 0.4;
  return Math.round(base * jitter);
}
