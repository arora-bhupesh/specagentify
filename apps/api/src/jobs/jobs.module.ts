import { Module } from '@nestjs/common';
import { OperationLifecycleService } from './operation-lifecycle.service';
import { OutboxService } from './outbox.service';

/**
 * Enqueueing and state transitions, shared by the API and the worker. Needs no
 * broker: work is handed over through outbox rows.
 */
@Module({
  providers: [OutboxService, OperationLifecycleService],
  exports: [OutboxService, OperationLifecycleService],
})
export class JobsModule {}
