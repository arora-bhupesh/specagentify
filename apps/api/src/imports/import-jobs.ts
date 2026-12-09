import { z } from 'zod';
import { defineJob } from '../jobs/job-contract';

/** Applies a confirmed import preview. Input is a reference only (04 §2). */
export const importCommitJob = defineJob({
  type: 'import.openapi-commit.v1',
  operationType: 'OPENAPI_IMPORT',
  input: z.object({ previewId: z.uuid() }).strict(),
  maxAttempts: 3,
});
