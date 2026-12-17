import { Module } from '@nestjs/common';
import { NotificationsCoreModule } from '../notifications/notifications-core.module';
import { EnrichToolsHandler } from './enrich-tools.handler';
import { EnrichmentCoreModule } from './enrichment-core.module';
import { llmClientProvider } from './llm/llm-client.provider';

/** Worker-side (S15): the only place that talks to the AI provider. */
@Module({
  imports: [EnrichmentCoreModule, NotificationsCoreModule],
  providers: [EnrichToolsHandler, llmClientProvider],
})
export class EnrichmentJobsModule {}
