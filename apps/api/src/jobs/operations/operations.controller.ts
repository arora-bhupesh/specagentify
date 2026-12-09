import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import {
  type Operation,
  type OperationDetail,
  operationListQuerySchema,
  type Page,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../../authz/workspace-context';
import { ZodValidationPipe } from '../../common/pipes/zod-validation.pipe';
import { OperationsService } from './operations.service';

@Controller('operations')
export class OperationsController {
  constructor(private readonly operations: OperationsService) {}

  @RequirePermission('workspace:read')
  @Get()
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(operationListQuerySchema))
    query: z.output<typeof operationListQuerySchema>,
  ): Promise<Page<Operation>> {
    return this.operations.list(workspace, query);
  }

  @RequirePermission('workspace:read')
  @Get(':id')
  get(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<OperationDetail> {
    return this.operations.get(workspace, id);
  }

  @RequirePermission('import:run')
  @HttpCode(200)
  @Post(':id/retry')
  retry(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<OperationDetail> {
    return this.operations.retry(workspace, id);
  }

  @RequirePermission('operations:manage')
  @HttpCode(200)
  @Post(':id/requeue')
  requeue(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<OperationDetail> {
    return this.operations.requeue(workspace, id);
  }

  @RequirePermission('import:run')
  @HttpCode(200)
  @Post(':id/cancel')
  cancel(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<OperationDetail> {
    return this.operations.cancel(workspace, id);
  }
}
