import { Readable } from 'node:stream';
import { Controller, Get, Query, Res, StreamableFile } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AuditEventView,
  auditExportQuerySchema,
  auditQuerySchema,
  type Page,
  type SecurityEventList,
} from '@specagentify/shared';
import type { Response } from 'express';
import type { z } from 'zod';
import { CurrentPrincipal } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { Authenticated, RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { AuditQueryService } from './audit-query.service';
import { AuditService } from './audit.service';

@Controller('workspaces')
export class AuditLogController {
  constructor(
    private readonly query: AuditQueryService,
    private readonly audit: AuditService,
  ) {}

  @RequirePermission('audit:read', { workspaceParam: 'id' })
  @Get(':id/audit')
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(auditQuerySchema))
    query: z.output<typeof auditQuerySchema>,
  ): Promise<Page<AuditEventView>> {
    return this.query.list(workspace, query);
  }

  @RequirePermission('audit:read', { workspaceParam: 'id' })
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  @Get(':id/audit/export')
  async export(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(auditExportQuerySchema))
    query: z.output<typeof auditExportQuerySchema>,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    await this.audit.record({
      action: 'audit.exported',
      workspaceId: workspace.workspaceId,
      metadata: {
        filter: Object.fromEntries(Object.entries(query).filter(([, v]) => v)),
      },
    });
    response.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Readable.from(this.query.exportCsv(workspace, query)), {
      type: 'text/csv; charset=utf-8',
      disposition: 'attachment; filename="audit.csv"',
    });
  }
}

@Controller('auth')
export class SecurityEventsController {
  constructor(private readonly query: AuditQueryService) {}

  /** The caller's own recent security actions (account security page). */
  @Authenticated()
  @Get('security-events')
  list(@CurrentPrincipal() principal: Principal): Promise<SecurityEventList> {
    if (principal.kind !== 'user') throw new AppException('FORBIDDEN');
    return this.query.securityEvents(principal.userId);
  }
}
