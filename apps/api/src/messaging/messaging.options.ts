import type { QueueType } from './topology';

export const MESSAGING_OPTIONS = Symbol('MESSAGING_OPTIONS');

export interface MessagingOptions {
  /** Broker URL; carries credentials, never log it. */
  url: string;
  queueType: QueueType;
  /** Topology name prefix (`sa`; tests use their own). */
  topologyPrefix: string;
  /** Shown in the RabbitMQ management UI. */
  connectionName: string;
  /** Max wait for a publisher confirm before the publish counts as failed. */
  publishTimeoutMs: number;
}
