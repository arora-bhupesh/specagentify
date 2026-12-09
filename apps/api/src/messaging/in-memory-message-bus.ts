import {
  BrokerUnavailableError,
  type MessageBus,
  type OutgoingMessage,
  UnroutableMessageError,
} from './message-bus';

/** Test double: records publishes and can simulate outages and lost queues. */
export class InMemoryMessageBus implements MessageBus {
  readonly published: OutgoingMessage[] = [];
  connected = true;
  /** Routing keys that currently have no queue. */
  readonly unroutable = new Set<string>();

  isReady(): boolean {
    return this.connected;
  }

  async publish(message: OutgoingMessage): Promise<void> {
    if (!this.connected) throw new BrokerUnavailableError();
    if (this.unroutable.has(message.routingKey)) {
      throw new UnroutableMessageError(message.routingKey);
    }
    this.published.push(message);
  }
}
