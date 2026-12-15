import { Body, Controller, Delete, Get, HttpCode, Param, Post } from '@nestjs/common';
import { createMcpGrantSchema, type McpGrant } from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { McpGrantsService } from './mcp-grants.service';

/**
 * Connected apps (S19): what MCP clients signed in with OAuth may reach.
 * The same people who may hold API keys may connect apps.
 */
@Controller('mcp-grants')
export class McpGrantsController {
  constructor(private readonly grants: McpGrantsService) {}

  @RequirePermission('apikeys:manage:own')
  @Get()
  async list(
    @ActiveWorkspace() workspace: WorkspaceContext,
  ): Promise<{ items: McpGrant[] }> {
    return { items: await this.grants.list(workspace) };
  }

  /** Called by the consent page just before it approves the sign-in. */
  @RequirePermission('apikeys:manage:own')
  @Post()
  create(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Body(new ZodValidationPipe(createMcpGrantSchema))
    body: z.output<typeof createMcpGrantSchema>,
  ): Promise<McpGrant> {
    return this.grants.create(workspace, body);
  }

  /** Revokes: the app's next request is refused. */
  @RequirePermission('apikeys:manage:own')
  @HttpCode(204)
  @Delete(':id')
  revoke(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('id') id: string,
  ): Promise<void> {
    return this.grants.revoke(workspace, id);
  }
}
