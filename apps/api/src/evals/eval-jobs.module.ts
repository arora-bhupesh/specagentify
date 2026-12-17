import { Module } from '@nestjs/common';
import { EnrichmentCoreModule } from '../enrichment/enrichment-core.module';
import { EnrichmentJobsModule } from '../enrichment/enrichment-jobs.module';
import { ExecutionCoreModule } from '../execution/execution-core.module';
import { ToolRegistryCache } from '../mcp/tool-registry.cache';
import { EvalRunHandler } from './eval-run.handler';
import { EvalTools } from './eval-tools.service';
import { StarterTasksHandler } from './starter-tasks.handler';

/**
 * Worker-side (S17). Imports no module with controllers: the worker has no
 * auth guards.
 */
@Module({
  imports: [EnrichmentCoreModule, EnrichmentJobsModule, ExecutionCoreModule],
  providers: [EvalRunHandler, StarterTasksHandler, EvalTools, ToolRegistryCache],
})
export class EvalJobsModule {}
