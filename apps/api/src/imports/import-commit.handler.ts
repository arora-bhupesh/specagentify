import { Injectable } from '@nestjs/common';
import type { ImportStats } from '@specagentify/shared';
import { JobHandler, type JobContext } from '../jobs/job-handler.decorator';
import { ImportCommitService } from './import-commit.service';
import { importCommitJob } from './import-jobs';

@Injectable()
@JobHandler(importCommitJob)
export class ImportCommitHandler {
  constructor(private readonly commit: ImportCommitService) {}

  run(ctx: JobContext<{ previewId: string }>): Promise<ImportStats> {
    return this.commit.apply(ctx);
  }
}
