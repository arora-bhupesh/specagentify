export const JOBS_TIMINGS = Symbol('JOBS_TIMINGS');

/** Worker timing knobs. Constants in production; tests shrink them. */
export interface JobsTimings {
  /** Relay poll interval when the outbox is idle. */
  relayPollMs: number;
  relayBatchSize: number;
  /** How long a relay claim on an outbox row lasts. */
  relayClaimSeconds: number;
  /** How often a running job refreshes `heartbeatAt`. */
  heartbeatMs: number;
  /** A RUNNING job whose heartbeat is older than this is presumed lost. */
  leaseMs: number;
  /** A QUEUED job whose message was sent this long ago and never picked up is presumed lost. */
  lostQueuedMs: number;
  /** Max wait for in-flight jobs at shutdown (under Docker's stop grace). */
  drainMs: number;
}

export const DEFAULT_JOBS_TIMINGS: JobsTimings = {
  relayPollMs: 1_000,
  relayBatchSize: 50,
  relayClaimSeconds: 30,
  heartbeatMs: 30_000,
  leaseMs: 120_000,
  lostQueuedMs: 30 * 60_000,
  drainMs: 8_000,
};
