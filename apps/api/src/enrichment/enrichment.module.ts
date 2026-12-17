import { Module } from '@nestjs/common';
import { ProjectsModule } from '../projects/projects.module';
import { EnrichmentCoreModule } from './enrichment-core.module';
import { EnrichmentController } from './enrichment.controller';
import { EnrichmentService } from './enrichment.service';

@Module({
  imports: [EnrichmentCoreModule, ProjectsModule],
  controllers: [EnrichmentController],
  providers: [EnrichmentService],
})
export class EnrichmentModule {}
