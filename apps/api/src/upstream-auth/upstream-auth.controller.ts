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
import {
  type AuthProfile,
  createAuthProfileSchema,
  updateAuthProfileSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { UpstreamAuthService } from './upstream-auth.service';

@Controller('projects/:slug/auth-profiles')
export class UpstreamAuthController {
  constructor(private readonly profiles: UpstreamAuthService) {}

  @RequirePermission('workspace:read')
  @Get()
  async list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
  ): Promise<{ items: AuthProfile[] }> {
    return { items: await this.profiles.list(workspace, slug) };
  }

  @RequirePermission('credentials:write')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(createAuthProfileSchema))
    body: z.output<typeof createAuthProfileSchema>,
  ): Promise<AuthProfile> {
    return this.profiles.create(workspace, slug, body);
  }

  @RequirePermission('credentials:write')
  @Patch(':profileId')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('profileId') profileId: string,
    @Body(new ZodValidationPipe(updateAuthProfileSchema))
    body: z.output<typeof updateAuthProfileSchema>,
  ): Promise<AuthProfile> {
    return this.profiles.update(workspace, slug, profileId, body);
  }

  @RequirePermission('credentials:write')
  @HttpCode(204)
  @Delete(':profileId')
  remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Param('profileId') profileId: string,
  ): Promise<void> {
    return this.profiles.remove(workspace, slug, profileId);
  }
}
