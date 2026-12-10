import {
  applyDecorators,
  Controller,
  Delete,
  Get,
  Post,
  Req,
  Res,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { Response } from 'express';
import { ROUTE_ACCESS_KEY, type RouteAccess } from '../authz/authz.decorators';
import { AppException } from '../common/errors/app-exception';
import { McpGuard, type McpRequest } from './mcp.guard';
import { McpService } from './mcp.service';
import { MCP_IP_LIMIT_PER_MINUTE } from './mcp-throttle';

/** Agent API key + project scope (see `McpGuard`). */
const McpAuth = () =>
  applyDecorators(
    SetMetadata<string, RouteAccess>(ROUTE_ACCESS_KEY, { kind: 'apiKey' }),
    UseGuards(McpGuard),
  );

const methodNotAllowed = () =>
  new AppException('BAD_REQUEST', {
    status: 405,
    message: 'This MCP server is stateless: send JSON-RPC messages with POST',
    headers: { Allow: 'POST' },
  });

/**
 * The per-project MCP endpoint, outside the `/api` prefix (S11), and one per
 * toolset (S20). Stateless
 * Streamable HTTP: no standalone SSE stream (GET) and no sessions (DELETE).
 */
@Controller('mcp')
@McpAuth()
@Throttle({ default: { limit: MCP_IP_LIMIT_PER_MINUTE, ttl: 60_000 } })
export class McpController {
  constructor(private readonly mcp: McpService) {}

  @Post(':projectSlug')
  async handle(@Req() request: McpRequest, @Res() response: Response): Promise<void> {
    await this.mcp.handle(request, response);
  }

  @Get(':projectSlug')
  stream(): never {
    throw methodNotAllowed();
  }

  @Delete(':projectSlug')
  endSession(): never {
    throw methodNotAllowed();
  }

  /** A toolset's endpoint (S20): the same server over a subset of tools. */
  @Post(':projectSlug/:toolsetSlug')
  async handleToolset(
    @Req() request: McpRequest,
    @Res() response: Response,
  ): Promise<void> {
    await this.mcp.handle(request, response);
  }

  @Get(':projectSlug/:toolsetSlug')
  streamToolset(): never {
    throw methodNotAllowed();
  }

  @Delete(':projectSlug/:toolsetSlug')
  endToolsetSession(): never {
    throw methodNotAllowed();
  }
}
