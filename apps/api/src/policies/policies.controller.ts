import {
  Body,
  Controller,
  Delete,
  Get,
  HttpCode,
  Param,
  Patch,
  Post,
  Query,
} from '@nestjs/common';
import {
  createPolicySchema,
  type Policy,
  policyListQuerySchema,
  type PolicyPreviewResult,
  policyPreviewSchema,
  updatePolicySchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { PoliciesService } from './policies.service';

/** Policies: guidance and guardrails for agents (S13). */
@Controller()
export class PoliciesController {
  constructor(private readonly policies: PoliciesService) {}

  @RequirePermission('workspace:read')
  @Get('policies')
  list(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Query(new ZodValidationPipe(policyListQuerySchema))
    query: z.output<typeof policyListQuerySchema>,
  ): Promise<Policy[]> {
    return this.policies.list(workspace, query);
  }

  @RequirePermission('policies:write')
  @Post('policies')
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createPolicySchema))
    body: z.output<typeof createPolicySchema>,
  ): Promise<Policy> {
    return this.policies.create(workspace, body);
  }

  @RequirePermission('policies:write')
  @Patch('policies/:id')
  update(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
    @Body(new ZodValidationPipe(updatePolicySchema))
    body: z.output<typeof updatePolicySchema>,
  ): Promise<Policy> {
    return this.policies.update(workspace, id, body);
  }

  @RequirePermission('policies:write')
  @HttpCode(204)
  @Delete('policies/:id')
  async remove(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<void> {
    await this.policies.remove(workspace, id);
  }

  /** "What the agent sees" and the call simulator; nothing is saved or counted. */
  @RequirePermission('workspace:read')
  @HttpCode(200)
  @Post('projects/:slug/policies/preview')
  preview(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(policyPreviewSchema))
    body: z.output<typeof policyPreviewSchema>,
  ): Promise<PolicyPreviewResult> {
    return this.policies.preview(workspace, slug, body);
  }
}
