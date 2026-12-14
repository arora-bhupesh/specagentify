import { type DynamicModule, type ModuleMetadata, Module } from '@nestjs/common';
import { ScheduleModule } from '@nestjs/schedule';
import { AuditModule } from './audit/audit.module';
import { AppLoggerModule } from './common/logging/logger.module';
import { NetModule } from './common/net/net.module';
import { CryptoModule } from './common/crypto/crypto.module';
import { IdempotencyModule } from './common/idempotency/idempotency.module';
import { AppConfigModule } from './config/config.module';
import { HealthModule } from './health/health.module';
import { JobsWorkerModule } from './jobs/jobs-worker.module';
import type { JobsTimings } from './jobs/jobs-timings';
import { MessagingModule } from './messaging/messaging.module';
import type { MessagingOptions } from './messaging/messaging.options';
import { ObservabilityModule } from './observability/observability.module';
import { PrismaModule } from './prisma/prisma.module';

export interface WorkerModuleOptions {
  messaging?: Partial<MessagingOptions>;
  timings?: Partial<JobsTimings>;
  /** Feature modules that provide `@JobHandler`s (S05+). */
  handlers?: ModuleMetadata['imports'];
}

/**
 * The worker process (`main.worker.ts`): consumers, outbox relay and
 * scheduler. Serves only `/api/health/*` over HTTP.
 */
@Module({})
export class WorkerModule {
  static forRoot(options: WorkerModuleOptions = {}): DynamicModule {
    return {
      module: WorkerModule,
      imports: [
        AppConfigModule,
        AppLoggerModule,
        ObservabilityModule,
        PrismaModule,
        CryptoModule,
        // Outbound HTTP and audit for the OAuth refresh tick (S08).
        NetModule,
        AuditModule,
        IdempotencyModule,
        HealthModule,
        ScheduleModule.forRoot(),
        MessagingModule.forRoot(options.messaging),
        JobsWorkerModule.forRoot(options.timings),
        ...(options.handlers ?? []),
      ],
    };
  }
}
