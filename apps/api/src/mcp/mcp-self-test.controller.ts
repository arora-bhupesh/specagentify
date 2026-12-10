import { Body, Controller, HttpCode, Param, Post } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import {
  type McpConnectionTestResult,
  mcpConnectionTestSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { RequirePermission } from '../authz/authz.decorators';
import { ActiveWorkspace, type WorkspaceContext } from '../authz/workspace-context';
import { ZodValidationPipe } from '../common/pipes/zod-validation.pipe';
import { McpSelfTestService } from './mcp-self-test.service';

@Controller('projects/:slug/mcp')
export class McpSelfTestController {
  constructor(private readonly selfTest: McpSelfTestService) {}

  /**
   * Checks a key against the project's MCP endpoint. The key is in the body
   * (never the URL or logs). Outcomes are 200 with `ok: false` and a reason;
   * only bad input is an error.
   */
  @RequirePermission('workspace:read')
  @Throttle({ default: { limit: 30, ttl: 60_000 } })
  @HttpCode(200)
  @Post('test')
  test(
    @ActiveWorkspace() workspace: WorkspaceContext,
    @Param('slug') slug: string,
    @Body(new ZodValidationPipe(mcpConnectionTestSchema))
    body: z.output<typeof mcpConnectionTestSchema>,
  ): Promise<McpConnectionTestResult> {
    return this.selfTest.test(workspace, slug, body.apiKey, body.toolsetSlug);
  }
}
