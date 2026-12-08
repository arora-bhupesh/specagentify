import { Module, type OnApplicationShutdown } from '@nestjs/common';
import * as Sentry from '@sentry/node';
import { shutdownTelemetry } from '../telemetry';

/** Flushes traces and pending error reports on graceful shutdown. */
@Module({})
export class ObservabilityModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await Promise.allSettled([shutdownTelemetry(), Sentry.close(2_000)]);
  }
}
