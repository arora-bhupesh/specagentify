import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationShutdown,
  type OnModuleInit,
} from '@nestjs/common';
import amqp, {
  type AmqpConnectionManager,
  type ChannelWrapper,
  type CreateChannelOpts,
} from 'amqp-connection-manager';
import { MESSAGING_OPTIONS, type MessagingOptions } from './messaging.options';
import { describeTopology, type TopologySpec, topologyNames } from './topology';

/**
 * The process's single AMQP connection (free tiers cap connections; 04 §1).
 * Publisher and consumer use separate channels on it. Reconnects forever with
 * a fixed delay; channels re-run their setup (topology) on every reconnect.
 */
@Injectable()
export class BrokerConnection implements OnModuleInit, OnApplicationShutdown {
  private readonly logger = new Logger(BrokerConnection.name);
  private manager?: AmqpConnectionManager;
  readonly names;
  readonly topology: TopologySpec;

  constructor(@Inject(MESSAGING_OPTIONS) private readonly options: MessagingOptions) {
    this.names = topologyNames(options.topologyPrefix);
    this.topology = describeTopology(this.names, options.queueType);
  }

  onModuleInit(): void {
    // Not awaited: the worker boots (and reports not-ready) while the broker
    // is down, then catches up when it returns.
    this.manager = amqp.connect([this.options.url], {
      heartbeatIntervalInSeconds: 15,
      reconnectTimeInSeconds: 5,
      connectionOptions: {
        clientProperties: { connection_name: this.options.connectionName },
      },
    });
    this.manager.on('connect', () => this.logger.log('Connected to message broker'));
    // Error messages from amqplib never include the URL; still log only the message.
    this.manager.on('disconnect', ({ err }) =>
      this.logger.warn(`Disconnected from message broker: ${err?.message ?? 'closed'}`),
    );
    this.manager.on('connectFailed', ({ err }) =>
      this.logger.warn(`Message broker connection failed: ${err.message}`),
    );
  }

  isConnected(): boolean {
    return this.manager?.isConnected() ?? false;
  }

  createChannel(options: CreateChannelOpts): ChannelWrapper {
    if (!this.manager) throw new Error('BrokerConnection used before init');
    const channel = this.manager.createChannel(options);
    // An EventEmitter 'error' without a listener crashes the process. Channel
    // errors (setup interrupted by a disconnect, a closing connection) are
    // recovered by the reconnect loop, so log them.
    channel.on('error', (error: unknown, info: { name?: string }) => {
      this.logger.warn(
        `Channel ${info.name ?? options.name ?? '?'} error: ${(error as Error).message}`,
      );
    });
    return channel;
  }

  get publishTimeoutMs(): number {
    return this.options.publishTimeoutMs;
  }

  async onApplicationShutdown(): Promise<void> {
    await this.close();
  }

  async close(): Promise<void> {
    const manager = this.manager;
    this.manager = undefined;
    await manager?.close();
  }
}
