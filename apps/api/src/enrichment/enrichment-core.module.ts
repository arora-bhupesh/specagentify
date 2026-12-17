import { Module } from '@nestjs/common';
import { JobsModule } from '../jobs/jobs.module';
import { EnrichmentStarter } from './enrichment-starter.service';
import { AiUsage } from './llm/ai-usage.service';

/** Starting AI runs (S15): used by the API and by imports in the worker. */
@Module({
  imports: [JobsModule],
  providers: [EnrichmentStarter, AiUsage],
  exports: [EnrichmentStarter, AiUsage],
})
export class EnrichmentCoreModule {}
