/**
 * Publishing side of the broker. Only the outbox relay may use it (D16,
 * enforced by ESLint): everything else writes outbox rows in a transaction.
 */

export const MESSAGE_BUS = Symbol('MESSAGE_BUS');

export interface OutgoingMessage {
  /** Outbox row id; becomes the AMQP message-id. */
  messageId: string;
  /** Queue name (`import`, `maintenance`…). */
  routingKey: string;
  /** Versioned job name, sent as the AMQP `type` property. */
  type: string;
  payload: unknown;
  headers: Record<string, string | number>;
  correlationId?: string;
}

export interface MessageBus {
  /** False while disconnected; the relay backs off instead of queueing. */
  isReady(): boolean;
  /**
   * Resolves once the broker confirmed the message AND routed it to a queue.
   * Rejects with `BrokerUnavailableError` or `UnroutableMessageError`.
   */
  publish(message: OutgoingMessage): Promise<void>;
}

export class BrokerUnavailableError extends Error {
  constructor(message = 'Message broker is not reachable') {
    super(message);
    this.name = 'BrokerUnavailableError';
  }
}

/** The broker confirmed the publish but no queue matched (e.g. it was deleted). */
export class UnroutableMessageError extends Error {
  constructor(routingKey: string) {
    super(`No queue is bound for routing key "${routingKey}"`);
    this.name = 'UnroutableMessageError';
  }
}
