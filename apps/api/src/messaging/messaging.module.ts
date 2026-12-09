import { type DynamicModule, Module, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type AppEnv, resolveRabbitUrl } from '../config/env';
import { HealthService } from '../health/health.service';
import { AmqpMessageBus } from './amqp-message-bus';
import { BrokerConnection } from './broker-connection';
import { MESSAGE_BUS } from './message-bus';
import { MessageConsumer } from './message-consumer';
import { MESSAGING_OPTIONS, type MessagingOptions } from './messaging.options';
import { DEFAULT_TOPOLOGY_PREFIX } from './topology';

/**
 * Broker access for the WORKER process only. The API never imports this
 * module: it writes outbox rows and the worker's relay publishes them.
 */
@Module({})
export class MessagingModule implements OnModuleInit {
  constructor(
    private readonly health: HealthService,
    private readonly connection: BrokerConnection,
  ) {}

  static forRoot(overrides: Partial<MessagingOptions> = {}): DynamicModule {
    return {
      module: MessagingModule,
      // Global so the worker builds it exactly once: one AMQP connection.
      global: true,
      providers: [
        {
          provide: MESSAGING_OPTIONS,
          inject: [ConfigService],
          useFactory: (config: ConfigService<AppEnv, true>): MessagingOptions => {
            const url = resolveRabbitUrl({
              RABBITMQ_URL: config.get('RABBITMQ_URL', { infer: true }),
              NODE_ENV: config.get('NODE_ENV', { infer: true }),
            });
            if (!url) throw new Error('RABBITMQ_URL is required to run the worker');
            return {
              url,
              queueType: config.get('RABBITMQ_QUEUE_TYPE', { infer: true }),
              topologyPrefix: DEFAULT_TOPOLOGY_PREFIX,
              connectionName: `specagentify-worker:${process.pid}`,
              publishTimeoutMs: 10_000,
              ...overrides,
            };
          },
        },
        BrokerConnection,
        AmqpMessageBus,
        { provide: MESSAGE_BUS, useExisting: AmqpMessageBus },
        MessageConsumer,
      ],
      exports: [BrokerConnection, MESSAGE_BUS, MessageConsumer],
    };
  }

  onModuleInit(): void {
    this.health.register('broker', async () => {
      if (!this.connection.isConnected()) throw new Error('broker disconnected');
    });
  }
}
