/**
 * The whole broker topology (04 §2, revised in the S04 plan). Small and fixed
 * so it fits hosted free tiers (< 15 queues), and asserted on every
 * (re)connect so a queue deleted as idle comes back by itself.
 *
 * - `<p>.jobs` (direct): routing key = queue name (`import`, `maintenance`…);
 *   the job name travels in the AMQP `type` property.
 * - `<p>.jobs.dlx` (fanout) → `<p>.dead`: exhausted and malformed messages,
 *   kept 14 days for inspection. The database is the source of truth for
 *   failures; this queue is a best-effort copy.
 *
 * Retries are delayed outbox rows, not TTL queues, so there is no retry
 * exchange.
 */

export const JOB_QUEUES = [
  'import',
  'enrichment',
  'maintenance',
  'notifications',
] as const;
export type JobQueue = (typeof JOB_QUEUES)[number];

export type QueueType = 'classic' | 'quorum';

/** Unacked messages per consumer (04 §3). */
export const PREFETCH: Readonly<Record<JobQueue, number>> = {
  import: 2,
  // Each job already makes several model calls at once.
  enrichment: 2,
  maintenance: 5,
  notifications: 5,
};

const DEAD_LETTER_TTL_MS = 14 * 24 * 60 * 60 * 1000;

export const DEFAULT_TOPOLOGY_PREFIX = 'sa';

export interface TopologyNames {
  jobsExchange: string;
  deadExchange: string;
  deadQueue: string;
  queue(name: JobQueue): string;
}

export function topologyNames(prefix: string = DEFAULT_TOPOLOGY_PREFIX): TopologyNames {
  return {
    jobsExchange: `${prefix}.jobs`,
    deadExchange: `${prefix}.jobs.dlx`,
    deadQueue: `${prefix}.dead`,
    queue: (name) => `${prefix}.${name}`,
  };
}

export interface ExchangeSpec {
  name: string;
  type: 'direct' | 'fanout';
}

export interface QueueSpec {
  name: string;
  arguments: Record<string, unknown>;
  bindings: { exchange: string; routingKey: string }[];
}

export interface TopologySpec {
  exchanges: ExchangeSpec[];
  queues: QueueSpec[];
}

/** Pure description of the topology; `assertTopology` applies it. */
export function describeTopology(
  names: TopologyNames,
  queueType: QueueType,
): TopologySpec {
  return {
    exchanges: [
      { name: names.jobsExchange, type: 'direct' },
      { name: names.deadExchange, type: 'fanout' },
    ],
    queues: [
      ...JOB_QUEUES.map((queue) => ({
        name: names.queue(queue),
        arguments: {
          'x-queue-type': queueType,
          'x-dead-letter-exchange': names.deadExchange,
        },
        bindings: [{ exchange: names.jobsExchange, routingKey: queue }],
      })),
      {
        name: names.deadQueue,
        arguments: { 'x-queue-type': queueType, 'x-message-ttl': DEAD_LETTER_TTL_MS },
        bindings: [{ exchange: names.deadExchange, routingKey: '' }],
      },
    ],
  };
}

/** The subset of an amqplib channel that topology assertion needs. */
export interface TopologyChannel {
  assertExchange(
    exchange: string,
    type: string,
    options?: { durable?: boolean },
  ): Promise<unknown>;
  assertQueue(
    queue: string,
    options?: { durable?: boolean; arguments?: Record<string, unknown> },
  ): Promise<unknown>;
  bindQueue(queue: string, source: string, pattern: string): Promise<unknown>;
}

/** Idempotent: safe on every connect. */
export async function assertTopology(
  channel: TopologyChannel,
  spec: TopologySpec,
): Promise<void> {
  for (const exchange of spec.exchanges) {
    await channel.assertExchange(exchange.name, exchange.type, { durable: true });
  }
  for (const queue of spec.queues) {
    await channel.assertQueue(queue.name, {
      durable: true,
      arguments: queue.arguments,
    });
    for (const binding of queue.bindings) {
      await channel.bindQueue(queue.name, binding.exchange, binding.routingKey);
    }
  }
}
