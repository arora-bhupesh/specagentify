import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type AuthUser,
  type CreateInviteInput,
  createInviteSchema,
  type InviteAccepted,
  type InviteCreated,
  type InviteList,
  type InviteLookup,
  type InviteTokenInput,
  inviteTokenSchema,
  type MemberList,
  type MemberView,
  type UpdateMemberInput,
  updateMemberSchema,
} from '@specagentify/shared';
import { CurrentPrincipal, CurrentUser } from '../auth/current-user.decorator';
import type { Principal } from '../auth/principal';
import { Authenticated, RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { InvitesService } from './invites.service';
import { MembersService } from './members.service';

@Controller('workspaces')
export class MembersController {
  constructor(
    private readonly members: MembersService,
    private readonly invites: InvitesService,
  ) {}

  /** Every member can see the team. */
  @RequirePermission('workspace:read', { workspaceParam: 'id' })
  @Get(':id/members')
  list(@ActiveWorkspace() workspace: WorkspaceContext): Promise<MemberList> {
    return this.members.list(workspace);
  }

  @RequirePermission('members:manage', { workspaceParam: 'id' })
  @Patch(':id/members/:userId')
  changeRole(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('userId') userId: string,
    @Body(new ZodValidationPipe(updateMemberSchema)) body: UpdateMemberInput,
  ): Promise<MemberView> {
    return this.members.changeRole(workspace, userId, body.role);
  }

  /** `members:manage` to remove others (checked in the service); anyone may leave. */
  @RequirePermission('workspace:read', { workspaceParam: 'id' })
  @Delete(':id/members/:userId')
  @HttpCode(204)
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('userId') userId: string,
  ): Promise<void> {
    await this.members.remove(workspace, userId);
  }

  @RequirePermission('members:manage', { workspaceParam: 'id' })
  @Get(':id/invites')
  listInvites(@ActiveWorkspace() workspace: WorkspaceContext): Promise<InviteList> {
    return this.invites.list(workspace);
  }

  /** Not idempotent-cached: the stored response would hold the token. */
  @RequirePermission('members:manage', { workspaceParam: 'id' })
  @Throttle({ default: { limit: 20, ttl: 60_000 } })
  @Post(':id/invites')
  createInvite(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createInviteSchema)) body: CreateInviteInput,
  ): Promise<InviteCreated> {
    return this.invites.create(workspace, body);
  }

  @RequirePermission('members:manage', { workspaceParam: 'id' })
  @Delete(':id/invites/:inviteId')
  @HttpCode(204)
  async revokeInvite(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('inviteId') inviteId: string,
  ): Promise<void> {
    await this.invites.revoke(workspace, inviteId);
  }
}

/** Invite links: the token travels in the body, never in a URL. */
@Controller('invites')
export class InviteAcceptController {
  constructor(private readonly invites: InvitesService) {}

  @Authenticated()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('lookup')
  @HttpCode(200)
  lookup(
    @CurrentPrincipal() principal: Principal,
    @Body(new ZodValidationPipe(inviteTokenSchema)) body: InviteTokenInput,
  ): Promise<InviteLookup> {
    return this.invites.lookup(userPrincipal(principal), body.token);
  }

  @Authenticated()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  @Post('accept')
  @HttpCode(200)
  accept(
    @CurrentPrincipal() principal: Principal,
    @CurrentUser() user: AuthUser,
    @Body(new ZodValidationPipe(inviteTokenSchema)) body: InviteTokenInput,
  ): Promise<InviteAccepted> {
    return this.invites.accept(userPrincipal(principal), user, body.token);
  }
}

function userPrincipal(principal: Principal) {
  if (principal.kind !== 'user') throw new AppException('FORBIDDEN');
  return principal;
}
