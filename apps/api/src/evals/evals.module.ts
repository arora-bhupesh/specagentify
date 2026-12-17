import { Module } from '@nestjs/common';
import { EnrichmentCoreModule } from '../enrichment/enrichment-core.module';
import { JobsModule } from '../jobs/jobs.module';
import { McpModule } from '../mcp/mcp.module';
import { ProjectsModule } from '../projects/projects.module';
import { EvalTools } from './eval-tools.service';
import { EvalsController } from './evals.controller';
import { EvalsService } from './evals.service';

@Module({
  imports: [EnrichmentCoreModule, JobsModule, McpModule, ProjectsModule],
  controllers: [EvalsController],
  providers: [EvalsService, EvalTools],
})
export class EvalsModule {}
