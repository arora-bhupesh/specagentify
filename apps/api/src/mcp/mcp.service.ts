import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Server } from '@modelcontextprotocol/sdk/server/index.js';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import {
  CallToolRequestSchema,
  type CallToolResult,
  ErrorCode,
  type ListToolsResult,
  ListToolsRequestSchema,
  McpError,
} from '@modelcontextprotocol/sdk/types.js';
import type { Response } from 'express';
import { type AgentPrincipal, agentKey } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import type { AppEnv } from '../config/env';
import { ExecutionService } from '../execution/execution.service';
import { errorResult, toCallToolResult } from './call-result.mapper';
import { buildInstructions } from './instructions.builder';
import type { McpProject, McpRequest } from './mcp.guard';
import { FixedWindowLimiter } from '../common/rate-limiter';
import { type RegisteredTool, ToolRegistryCache } from './tool-registry.cache';
import { type McpToolset, servedTools } from './toolset-scope';

export const PAGE_SIZE = 200;
const SERVER_INFO = { name: 'specagentify', version: '1.0.0' } as const;

/** Which tools a key may see and call: read-only, mutating, both or none. */
export type Tier = 'r' | 'w' | 'rw' | '';

export function tierOf(capabilities: readonly string[]): Tier {
  const read = capabilities.includes('mcp:tools:call:read') ? 'r' : '';
  const write = capabilities.includes('mcp:tools:call:write') ? 'w' : '';
  return `${read}${write}` as Tier;
}

const visibleIn = (tier: Tier, tool: RegisteredTool): boolean =>
  tier.includes(tool.readOnly ? 'r' : 'w');

/** `s`: the toolset version, on toolset endpoints only (S20). */
type Cursor = { v: number; s?: number; t: Tier; o: number };

export function encodeCursor(cursor: Cursor): string {
  return Buffer.from(JSON.stringify(cursor)).toString('base64url');
}

export function decodeCursor(raw: string): Cursor | null {
  try {
    const value = JSON.parse(Buffer.from(raw, 'base64url').toString('utf8')) as Cursor;
    if (
      !Number.isInteger(value.v) ||
      typeof value.t !== 'string' ||
      !Number.isInteger(value.o) ||
      value.o < 0 ||
      (value.s !== undefined && !Number.isInteger(value.s))
    ) {
      return null;
    }
    return value.s === undefined
      ? { v: value.v, t: value.t, o: value.o }
      : { v: value.v, s: value.s, t: value.t, o: value.o };
  } catch {
    return null;
  }
}

/**
 * Serves one MCP request (S11): a fresh low-level `Server` + stateless
 * Streamable HTTP transport (JSON responses) per HTTP request — the SDK's
 * stateless pattern. The expensive part, the tool list, is cached.
 */
/** How messages name the agent's credential. */
function credentialLabel(principal: AgentPrincipal): string {
  return principal.kind === 'apiKey' ? 'API key' : 'connection';
}

@Injectable()
export class McpService {
  private readonly logger = new Logger(McpService.name);
  private readonly toolLimiter = new FixedWindowLimiter();
  private readonly maxChars: number;
  private readonly toolLimit: number;

  constructor(
    private readonly registry: ToolRegistryCache,
    private readonly execution: ExecutionService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.maxChars = config.get('MCP_MAX_RESULT_CHARS', { infer: true });
    this.toolLimit = config.get('MCP_TOOL_RATE_LIMIT_PER_MINUTE', { infer: true });
  }

  async handle(request: McpRequest, response: Response): Promise<void> {
    const principal = request.principal!;
    const project = request.mcpProject!;
    const toolset = request.mcpToolset;
    const requestId = request.id;
    // Instructions (with policy guidance) only matter to `initialize`; other
    // methods load the registry inside `guarded`, so their errors stay JSON-RPC.
    // Cached; an error here reaches the exception filter (500 + request id).
    const policies = isInitialize(request.body)
      ? (await this.registryOf(project)).instructionsPolicies.text
      : '';
    const server = new Server(SERVER_INFO, {
      capabilities: { tools: { listChanged: false } },
      instructions: buildInstructions({
        projectName: project.name,
        projectDescription: project.description,
        capabilities: principal.capabilities,
        policies,
        ...(toolset ? { toolset } : {}),
      }),
    });
    server.setRequestHandler(ListToolsRequestSchema, (message) =>
      this.guarded(requestId, () =>
        this.listTools(principal, project, toolset, message.params?.cursor),
      ),
    );
    server.setRequestHandler(CallToolRequestSchema, (message) =>
      this.guarded(requestId, () =>
        this.callTool(
          principal,
          project,
          toolset,
          message.params.name,
          message.params.arguments,
          requestId,
        ),
      ),
    );
    // The web-standard transport (no Node adapter): Express has already
    // parsed the JSON body, and JSON-response mode never streams.
    const transport = new WebStandardStreamableHTTPServerTransport({
      sessionIdGenerator: undefined,
      enableJsonResponse: true,
    });
    try {
      await server.connect(transport);
      const answer = await transport.handleRequest(toWebRequest(request), {
        parsedBody: request.body,
      });
      response.status(answer.status);
      answer.headers.forEach((value, name) => response.setHeader(name, value));
      response.end(await answer.text());
    } finally {
      void transport.close();
      void server.close();
    }
  }

  private async listTools(
    principal: AgentPrincipal,
    project: McpProject,
    toolset: McpToolset | undefined,
    cursor: string | undefined,
  ): Promise<ListToolsResult> {
    if (!principal.capabilities.includes('mcp:tools:list')) {
      throw new McpError(
        ErrorCode.InvalidRequest,
        `This ${credentialLabel(principal)} lacks the mcp:tools:list capability`,
      );
    }
    const registry = await this.registryOf(project);
    const tier = tierOf(principal.capabilities);
    const visible = servedTools(registry, toolset).filter((tool) =>
      visibleIn(tier, tool),
    );
    let offset = 0;
    if (cursor !== undefined) {
      const decoded = decodeCursor(cursor);
      if (
        !decoded ||
        decoded.v !== registry.version ||
        decoded.s !== toolset?.version ||
        decoded.t !== tier ||
        decoded.o > visible.length
      ) {
        throw new McpError(
          ErrorCode.InvalidParams,
          'Invalid or expired cursor: the tool list changed. List again from the start.',
        );
      }
      offset = decoded.o;
    }
    const end = offset + PAGE_SIZE;
    return {
      tools: visible
        .slice(offset, end)
        .map((tool) => tool.wire) as unknown as ListToolsResult['tools'],
      ...(end < visible.length
        ? {
            nextCursor: encodeCursor(
              toolset
                ? { v: registry.version, s: toolset.version, t: tier, o: end }
                : { v: registry.version, t: tier, o: end },
            ),
          }
        : {}),
    };
  }

  private async callTool(
    principal: AgentPrincipal,
    project: McpProject,
    toolset: McpToolset | undefined,
    name: string,
    args: Record<string, unknown> | undefined,
    requestId: string | undefined,
  ): Promise<CallToolResult> {
    const registry = await this.registryOf(project);
    const tool = registry.byName.get(name);
    if (
      !tool ||
      !visibleIn(tierOf(principal.capabilities), tool) ||
      (toolset && !servedTools(registry, toolset).includes(tool))
    ) {
      throw unknownTool(name);
    }
    const retryAfterMs = this.toolLimiter.hit(
      `${agentKey(principal)}|${tool.id}`,
      this.toolLimit,
    );
    if (retryAfterMs !== undefined) {
      return errorResult(
        {
          code: 'RATE_LIMITED',
          message: `Too many calls of this tool with this ${credentialLabel(principal)} (limit ${this.toolLimit} per minute)`,
          details: { retryAfterMs },
        },
        this.maxChars,
      );
    }
    const result = await this.execution.execute({
      caller: 'mcp',
      principal,
      workspaceId: project.workspaceId,
      projectId: project.id,
      toolId: tool.id,
      ...(toolset ? { toolsetId: toolset.id } : {}),
      args: args ?? {},
      ...(requestId ? { requestId } : {}),
    });
    const validateOutput = registry.outputValidator(tool);
    return toCallToolResult(result, {
      maxChars: this.maxChars,
      ...(validateOutput ? { validateOutput } : {}),
    });
  }

  private registryOf(project: McpProject) {
    return this.registry.get(
      project.workspaceId,
      project.id,
      project.toolsVersion,
      project.policyVersion,
    );
  }

  /**
   * The SDK would send a thrown error's message to the agent. Only protocol
   * errors pass; a tool deleted mid-call is an unknown tool; anything else
   * is logged and reported as an internal error with the request id.
   */
  private async guarded<T>(
    requestId: string | undefined,
    run: () => Promise<T>,
  ): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof McpError) throw error;
      if (error instanceof AppException && error.code === 'NOT_FOUND') {
        throw new McpError(ErrorCode.InvalidParams, 'Unknown tool');
      }
      this.logger.error(
        `MCP request ${requestId ?? '-'} failed: ${(error as Error)?.message}`,
        (error as Error)?.stack,
      );
      throw new McpError(
        ErrorCode.InternalError,
        `Internal error${requestId ? ` (request ${requestId})` : ''}`,
      );
    }
  }
}

/** Express request → Fetch `Request` (headers only; the body is passed parsed). */
function toWebRequest(request: McpRequest): Request {
  const headers = new Headers();
  for (const [name, value] of Object.entries(request.headers)) {
    if (value === undefined) continue;
    for (const item of Array.isArray(value) ? value : [value])
      headers.append(name, item);
  }
  return new Request(new URL(request.originalUrl, 'http://localhost'), {
    method: request.method,
    headers,
  });
}

function unknownTool(name: string): McpError {
  return new McpError(ErrorCode.InvalidParams, `Unknown tool: ${name.slice(0, 200)}`);
}

function isInitialize(body: unknown): boolean {
  const messages = Array.isArray(body) ? body : [body];
  return messages.some(
    (m) =>
      typeof m === 'object' &&
      m !== null &&
      (m as { method?: unknown }).method === 'initialize',
  );
}
