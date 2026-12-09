import { Module, type OnApplicationShutdown } from '@nestjs/common';
import { shutdownTelemetry } from '../telemetry';

/** Flushes pending traces on graceful shutdown. */
@Module({})
export class ObservabilityModule implements OnApplicationShutdown {
  async onApplicationShutdown(): Promise<void> {
    await shutdownTelemetry();
  }
}
