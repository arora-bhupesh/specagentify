import {
  Inject,
  Injectable,
  Logger,
  type OnApplicationBootstrap,
} from '@nestjs/common';
import { BrokerConnection } from '../messaging/broker-connection';
import { MessageConsumer } from '../messaging/message-consumer';
import { JobRunner } from './job-runner.service';
import { JOBS_TIMINGS, type JobsTimings } from './jobs-timings';
import { OutboxRelay } from './outbox-relay.service';
import { SchedulerService } from './scheduler.service';

/**
 * Starts the worker's moving parts and stops them in a safe order. `drain()`
 * must run BEFORE `app.close()`: Nest disconnects Prisma in `onModuleDestroy`,
 * which would pull the database out from under in-flight jobs.
 */
@Injectable()
export class WorkerLifecycle implements OnApplicationBootstrap {
  private readonly logger = new Logger(WorkerLifecycle.name);
  private draining?: Promise<void>;

  constructor(
    private readonly runner: JobRunner,
    private readonly consumer: MessageConsumer,
    private readonly relay: OutboxRelay,
    private readonly scheduler: SchedulerService,
    private readonly connection: BrokerConnection,
    @Inject(JOBS_TIMINGS) private readonly timings: JobsTimings,
  ) {}

  async onApplicationBootstrap(): Promise<void> {
    this.runner.discover();
    await this.runner.start(this.consumer);
    this.relay.start();
    this.logger.log(
      `Worker started (${this.runner.queues().length} queue(s) with handlers)`,
    );
  }

  /** 1. scheduler 2. consumers + in-flight jobs 3. relay 4. broker connection. */
  drain(): Promise<void> {
    this.draining ??= (async () => {
      await this.scheduler.stop();
      await this.consumer.drain(this.timings.drainMs);
      await this.relay.stop();
      await this.connection.close();
      this.logger.log('Worker drained');
    })();
    return this.draining;
  }
}
