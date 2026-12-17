import { MAX_ENRICHMENT_TOOLS } from '@specagentify/shared';
import { z } from 'zod';
import { defineJob } from '../jobs/job-contract';

/** One AI run over up to 300 tools of a project (S15). */
export const enrichToolsJob = defineJob({
  type: 'enrichment.tools.v1',
  operationType: 'SCHEMA_ENRICHMENT',
  input: z
    .object({
      toolIds: z.array(z.uuid()).min(1).max(MAX_ENRICHMENT_TOOLS),
      quality: z.boolean(),
    })
    .strict(),
  maxAttempts: 5,
});
