// Must stay the first import: instruments http/nest/prisma before they load.
// Set OTEL_SERVICE_NAME=specagentify-worker for this process (dev script, Docker target).
import './telemetry';
import { Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import type { NestExpressApplication } from '@nestjs/platform-express';
import { Logger as PinoLogger } from 'nestjs-pino';
import type { AppEnv } from './config/env';

async function bootstrap(): Promise<void> {
  // Imported lazily so env validation errors reach the handler below.
  const { WorkerModule } = await import('./worker.module');
  const { WorkerLifecycle } = await import('./jobs/worker-lifecycle.service');
  const { ImportJobsModule } = await import('./imports/import-jobs.module');
  const { EnrichmentJobsModule } = await import('./enrichment/enrichment-jobs.module');
  const { EvalJobsModule } = await import('./evals/eval-jobs.module');
  const { MemberJobsModule } = await import('./members/member-jobs.module');
  const { NotificationJobsModule } =
    await import('./notifications/notification-jobs.module');
  const app = await NestFactory.create<NestExpressApplication>(
    WorkerModule.forRoot({
      handlers: [
        ImportJobsModule,
        EnrichmentJobsModule,
        EvalJobsModule,
        MemberJobsModule,
        NotificationJobsModule,
      ],
    }),
    { bufferLogs: true },
  );
  app.useLogger(app.get(PinoLogger));
  app.setGlobalPrefix('api');

  // Explicit drain instead of enableShutdownHooks(): in-flight jobs must
  // finish before Nest disconnects Prisma.
  let stopping = false;
  const shutdown = async (signal: string): Promise<void> => {
    if (stopping) return;
    stopping = true;
    Logger.log(`${signal} received; draining worker`, 'Bootstrap');
    try {
      await app.get(WorkerLifecycle).drain();
      await app.close();
      process.exit(0);
    } catch (error) {
      Logger.error(`Shutdown failed: ${(error as Error).message}`, 'Bootstrap');
      process.exit(1);
    }
  };
  process.once('SIGTERM', (signal) => void shutdown(signal));
  process.once('SIGINT', (signal) => void shutdown(signal));

  const port = app.get(ConfigService<AppEnv, true>).get('WORKER_PORT', { infer: true });
  await app.listen(port);
  Logger.log(
    `Worker health on port ${port} (/api/health/live, /api/health/ready)`,
    'Bootstrap',
  );
}

bootstrap().catch((error: unknown) => {
  console.error(error instanceof Error ? error.message : error);
  process.exit(1);
});
