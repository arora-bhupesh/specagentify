import {
  Injectable,
  Logger,
  type OnModuleDestroy,
  type OnModuleInit,
} from '@nestjs/common';
import type { ConfirmChannel, ConsumeMessage } from 'amqplib';
import type { ChannelWrapper } from 'amqp-connection-manager';
import { BrokerConnection } from './broker-connection';
import {
  BrokerUnavailableError,
  type MessageBus,
  type OutgoingMessage,
  UnroutableMessageError,
} from './message-bus';
import { assertTopology } from './topology';

/**
 * Publishes on a confirm channel with `mandatory: true`. A confirm alone is
 * not enough: the broker confirms (and drops) messages no queue is bound for,
 * e.g. after a hosted broker deleted an idle queue. RabbitMQ sends
 * `basic.return` before `basic.ack`, so a returned id is known by the time
 * the confirm resolves; that publish fails and the topology is re-asserted.
 *
 * Only the outbox relay may import this (ESLint); see `message-bus.ts`.
 */
@Injectable()
export class AmqpMessageBus implements MessageBus, OnModuleInit, OnModuleDestroy {
  private readonly logger = new Logger(AmqpMessageBus.name);
  private channel?: ChannelWrapper;
  private readonly returned = new Set<string>();

  private readonly watchReturns = async (channel: ConfirmChannel): Promise<void> => {
    channel.on('return', (message: ConsumeMessage) => {
      const id = message.properties.messageId as string | undefined;
      if (id) this.returned.add(id);
    });
  };

  private readonly declareTopology = async (channel: ConfirmChannel): Promise<void> => {
    await assertTopology(channel, this.connection.topology);
  };

  constructor(private readonly connection: BrokerConnection) {}

  onModuleInit(): void {
    this.channel = this.connection.createChannel({
      name: 'publisher',
      confirm: true,
      publishTimeout: this.connection.publishTimeoutMs,
    });
    void this.channel.addSetup(this.watchReturns);
    void this.channel.addSetup(this.declareTopology);
  }

  isReady(): boolean {
    return this.connection.isConnected();
  }

  async publish(message: OutgoingMessage): Promise<void> {
    const channel = this.channel;
    if (!channel || !this.isReady()) throw new BrokerUnavailableError();
    try {
      await channel.publish(
        this.connection.names.jobsExchange,
        message.routingKey,
        Buffer.from(JSON.stringify(message.payload)),
        {
          persistent: true,
          mandatory: true,
          contentType: 'application/json',
          messageId: message.messageId,
          type: message.type,
          correlationId: message.correlationId,
          headers: message.headers,
          timeout: this.connection.publishTimeoutMs,
        },
      );
    } catch (error) {
      this.returned.delete(message.messageId);
      throw this.isReady()
        ? error
        : new BrokerUnavailableError(`Publish failed: ${(error as Error).message}`);
    }
    if (this.returned.delete(message.messageId)) {
      await this.reassertTopology();
      throw new UnroutableMessageError(message.routingKey);
    }
  }

  private async reassertTopology(): Promise<void> {
    try {
      await this.channel?.removeSetup(this.declareTopology);
      await this.channel?.addSetup(this.declareTopology);
      this.logger.warn('Message was unroutable; topology re-asserted');
    } catch (error) {
      this.logger.error(`Re-asserting topology failed: ${(error as Error).message}`);
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.channel?.close();
  }
}
