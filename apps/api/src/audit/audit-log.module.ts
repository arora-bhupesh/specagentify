import { Module } from '@nestjs/common';
import { AuditLogController, SecurityEventsController } from './audit-log.controller';
import { AuditQueryService } from './audit-query.service';

/** Audit log reading (S18). Writing lives in the global `AuditModule`. */
@Module({
  controllers: [AuditLogController, SecurityEventsController],
  providers: [AuditQueryService],
})
export class AuditLogModule {}
