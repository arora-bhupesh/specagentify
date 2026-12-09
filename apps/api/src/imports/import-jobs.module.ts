import { Module } from '@nestjs/common';
import { StorageCoreModule } from '../storage/storage-core.module';
import { ImportCommitHandler } from './import-commit.handler';
import { ImportCommitService } from './import-commit.service';

/** Worker-side import handlers (registered in main.worker.ts). */
@Module({
  imports: [StorageCoreModule],
  providers: [ImportCommitService, ImportCommitHandler],
  exports: [ImportCommitService],
})
export class ImportJobsModule {}
