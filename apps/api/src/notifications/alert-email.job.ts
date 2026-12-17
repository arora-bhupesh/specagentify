import { z } from 'zod';
import { defineJob } from '../jobs/job-contract';

/** One email for one notification (S21). Created without a creator. */
export const alertEmailJob = defineJob({
  type: 'notifications.alert-email.v1',
  operationType: 'EMAIL_DELIVERY',
  input: z.object({ notificationId: z.uuid() }).strict(),
  maxAttempts: 5,
});
