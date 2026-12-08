import { Body, Controller, Get, HttpCode, Patch, Post } from '@nestjs/common';
import {
  type AuthUser,
  type Session,
  type UpdateWorkspaceInput,
  updateWorkspaceSchema,
  type WorkspaceList,
  type WorkspaceView,
} from '@specagentify/shared';
import { CurrentPrincipal, CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { Authenticated, RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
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
  constructor(private readonly workspaces: WorkspacesService) {}

  @Authenticated()
  @Get()
  async list(
    @CurrentUser() user: AuthUser,
    @CurrentPrincipal() principal: Principal,
  ): Promise<WorkspaceList> {
    const session = await this.workspaces.session(user, principal);
    return { items: session.workspaces };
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
