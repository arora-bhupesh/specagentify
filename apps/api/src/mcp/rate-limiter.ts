/**
 * Fixed one-minute windows per key, in memory (per API instance, like the
 * S09 breaker). Expired windows are swept when the map grows large.
 */
export class FixedWindowLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(
    private readonly windowMs = 60_000,
    private readonly sweepAt = 10_000,
    private readonly now: () => number = Date.now,
  ) {}

  /** Counts a hit. Returns undefined when allowed, else ms until it resets. */
  hit(key: string, limit: number): number | undefined {
    const now = this.now();
    let window = this.windows.get(key);
    if (!window || now - window.start >= this.windowMs) {
      if (!window && this.windows.size >= this.sweepAt) this.sweep(now);
      window = { start: now, count: 0 };
      this.windows.set(key, window);
    }
    if (window.count >= limit) return window.start + this.windowMs - now;
    window.count += 1;
    return undefined;
  }

  get size(): number {
    return this.windows.size;
  }

  private sweep(now: number): void {
    for (const [key, window] of this.windows) {
      if (now - window.start >= this.windowMs) this.windows.delete(key);
    }
  }
}
