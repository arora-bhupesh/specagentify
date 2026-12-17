import { Module } from '@nestjs/common';
import { EnrichmentCoreModule } from '../enrichment/enrichment-core.module';
import { StorageCoreModule } from '../storage/storage-core.module';
import { ImportCommitHandler } from './import-commit.handler';
import { ImportCommitService } from './import-commit.service';

/** Worker-side import handlers (registered in main.worker.ts). */
@Module({
  imports: [StorageCoreModule, EnrichmentCoreModule],
  providers: [ImportCommitService, ImportCommitHandler],
  exports: [ImportCommitService],
})
export class ImportJobsModule {}
