import { z } from 'zod';
import { defineJob } from '../jobs/job-contract';

/**
 * Sends one invite email. The input is only the invite id: operation input
 * is readable by every member, so no address and no token go in it.
 */
export const inviteEmailJob = defineJob({
  type: 'notifications.email.v1',
  operationType: 'EMAIL_DELIVERY',
  input: z.object({ inviteId: z.uuid() }).strict(),
  maxAttempts: 5,
});
