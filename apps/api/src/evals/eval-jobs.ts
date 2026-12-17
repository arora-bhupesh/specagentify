import { z } from 'zod';
import { defineJob } from '../jobs/job-contract';

/** One pass of a model over a suite (S17). Finished tasks survive a retry. */
export const evalRunJob = defineJob({
  type: 'enrichment.eval-run.v1',
  operationType: 'EVAL_RUN',
  input: z.object({ runId: z.uuid() }).strict(),
  maxAttempts: 5,
});

/** Writes a first suite from the project's tools (S17). */
export const evalTasksJob = defineJob({
  type: 'enrichment.eval-tasks.v1',
  operationType: 'EVAL_RUN',
  input: z.object({}).strict(),
});
