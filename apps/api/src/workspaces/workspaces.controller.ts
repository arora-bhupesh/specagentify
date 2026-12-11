import { Readable } from 'node:stream';
import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Patch,
  Post,
  Res,
  StreamableFile,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AuthUser,
  type CreateWorkspaceInput,
  createWorkspaceSchema,
  type DeleteWorkspaceInput,
  deleteWorkspaceSchema,
  type Session,
  type UpdateWorkspaceInput,
  updateWorkspaceSchema,
  type WorkspaceList,
  type WorkspaceView,
} from '@specagentify/shared';
import type { Response } from 'express';
import { AuditService } from '../audit/audit.service';
import { CurrentPrincipal, CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { Authenticated, RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { WorkspaceExportService } from './workspace-export.service';
import { WorkspacesService } from './workspaces.service';

/** `GET /api/auth/me`: user + workspaces. Provisions on first sign-in. */
@Controller('auth')
export class SessionController {
  constructor(private readonly workspaces: WorkspacesService) {}

  @Authenticated()
  @Get('me')
  me(
    @CurrentUser() user: AuthUser,
    @CurrentPrincipal() principal: Principal,
  ): Promise<Session> {
    return this.workspaces.session(user, principal);
  }
}

@Controller('workspaces')
export class WorkspacesController {
  constructor(
    private readonly workspaces: WorkspacesService,
    private readonly exporter: WorkspaceExportService,
    private readonly audit: AuditService,
  ) {}

  @Authenticated()
  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WorkspaceList> {
    const session = await this.workspaces.session(user, principal);
    return { items: session.workspaces };
  }

  /** A new team workspace; the caller becomes its owner. */
  @Authenticated()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post()
  create(
    @CurrentUser() user: AuthUser,
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodValidationPipe(createWorkspaceSchema)) body: CreateWorkspaceInput,
  ): Promise<WorkspaceView> {
    if (principal.kind !== 'user') throw new AppException('FORBIDDEN');
    return this.workspaces.create(user, principal, body);
  }

  /** Type-to-confirm soft delete; purged after 30 days. */
  @RequirePermission('workspace:manage', { workspaceParam: 'id' })
  @Delete(':id')
  @HttpCode(204)
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(deleteWorkspaceSchema)) body: DeleteWorkspaceInput,
  ): Promise<void> {
    await this.workspaces.remove(workspace, body.confirmName);
  }

  /** Configuration as JSON (no secrets, members, activity or audit). */
  @RequirePermission('workspace:manage', { workspaceParam: 'id' })
  @Throttle({ default: { limit: 3, ttl: 60_000 } })
  @Post(':id/export')
  @HttpCode(200)
  async export(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Res({ passthrough: true }) response: Response,
  ): Promise<StreamableFile> {
    await this.audit.record({
      action: 'workspace.exported',
      workspaceId: workspace.workspaceId,
      target: { type: 'Workspace', id: workspace.workspaceId },
    });
    response.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(Readable.from(this.exporter.export(workspace)), {
      type: 'application/json',
      disposition: 'attachment; filename="workspace-export.json"',
    });
  }

  @RequirePermission('workspace:manage', { workspaceParam: 'id' })
  @Patch(':id')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(updateWorkspaceSchema)) body: UpdateWorkspaceInput,
  ): Promise<WorkspaceView> {
    return this.workspaces.update(workspace, body);
  }

  /** Remember this workspace as the user's default (cross-device). */
  @RequirePermission('workspace:read', { workspaceParam: 'id' })
  @Post(':id/activate')
  @HttpCode(204)
  async activate(@ActiveWorkspace() workspace: WorkspaceContext): Promise<void> {
    await this.workspaces.activate(workspace);
  }
}
