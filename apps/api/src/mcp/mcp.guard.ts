import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKeyAuthService, ApiKeyRejected } from '../api-keys/api-key-auth.service';
import type { ApiKeyPrincipal, AuthenticatedRequest } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import { RequestContext } from '../common/request-context/request-context';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { type McpToolset, parseStoredRules } from './toolset-scope';

/** The project an MCP request addresses, resolved once by the guard. */
export interface McpProject {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  toolsVersion: number;
  policyVersion: number;
}

export type McpRequest = AuthenticatedRequest & {
  principal?: ApiKeyPrincipal;
  mcpProject?: McpProject;
  /** Set on `/mcp/:projectSlug/:toolsetSlug` (S20). */
  mcpToolset?: McpToolset;
};

/** One answer for "doesn't exist" and "not yours", so scope can't be probed. */
const notFound = () => new AppException('NOT_FOUND', { message: 'Project not found' });

const HOST = /^[A-Za-z0-9.\-:[\]]{1,255}$/;

/** RFC 9728 pointer for OAuth-capable clients (the document arrives with S19). */
export function resourceMetadataUrl(request: McpRequest): string | undefined {
  const host = request.get?.('host');
  if (!host || !HOST.test(host)) return undefined;
  const slug = encodeURIComponent(String(request.params?.projectSlug ?? ''));
  return `${request.protocol}://${host}/.well-known/oauth-protected-resource/mcp/${slug}`;
}

/**
 * `/mcp/:projectSlug` access, in order (S11):
 * 1. `Origin`, when sent, must be allowlisted (DNS-rebinding defence) → 403;
 * 2. a valid agent API key → 401 with `WWW-Authenticate`;
 * 3. the slug must name a live project the key may reach → 404 (the same
 *    answer whether it doesn't exist or isn't in scope);
 * 4. (S20) a key limited to toolsets reaches only those toolset endpoints;
 *    a toolset slug must name a toolset of the project the key may use → 404.
 */
@Injectable()
export class McpGuard implements CanActivate {
  private readonly logger = new Logger(McpGuard.name);
  private readonly allowedOrigins: ReadonlySet<string>;

  constructor(
    private readonly auth: ApiKeyAuthService,
    private readonly prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.allowedOrigins = new Set(config.get('MCP_ALLOWED_ORIGINS', { infer: true }));
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const origin = request.headers.origin;
    if (origin !== undefined && !this.allowedOrigins.has(origin)) {
      throw new AppException('FORBIDDEN', {
        message: 'This origin may not call the MCP server',
      });
    }

    let principal: ApiKeyPrincipal;
    try {
      principal = await this.auth.authenticate(
        request.headers.authorization,
        request.ip ?? null,
      );
    } catch (error) {
      if (error instanceof ApiKeyRejected) {
        this.logger.warn(`MCP API key refused (${error.reason})`);
        const metadata = resourceMetadataUrl(request);
        throw new AppException('API_KEY_INVALID', {
          headers: {
            'WWW-Authenticate': metadata
              ? `Bearer realm="specagentify", resource_metadata="${metadata}"`
              : 'Bearer realm="specagentify"',
          },
        });
      }
      throw error;
    }

    const slug = String(request.params.projectSlug ?? '');
    const project = await this.prisma.project.findFirst({
      where: {
        workspaceId: principal.workspaceId,
        slug,
        deletedAt: null,
        id: { in: principal.projects.map((p) => p.projectId) },
      },
      select: {
        id: true,
        workspaceId: true,
        name: true,
        description: true,
        toolsVersion: true,
        policyVersion: true,
      },
    });
    if (!project) throw notFound();

    const allowed =
      principal.projects.find((p) => p.projectId === project.id)?.toolsetIds ?? null;
    const toolsetSlug = request.params.toolsetSlug;
    let toolset: McpToolset | undefined;
    if (toolsetSlug === undefined) {
      if (allowed !== null) throw notFound();
    } else {
      const row = await this.prisma.toolset.findFirst({
        where: {
          workspaceId: principal.workspaceId,
          projectId: project.id,
          slug: String(toolsetSlug),
          ...(allowed !== null ? { id: { in: allowed } } : {}),
        },
        select: {
          id: true,
          slug: true,
          name: true,
          instructions: true,
          version: true,
          rules: true,
          tools: { select: { toolId: true } },
        },
      });
      if (!row) throw notFound();
      const { rules, valid } = parseStoredRules(row.rules);
      if (!valid)
        this.logger.warn(`Toolset ${row.id} has unreadable rules; using picks only`);
      toolset = {
        id: row.id,
        slug: row.slug,
        name: row.name,
        instructions: row.instructions,
        version: row.version,
        rules,
        pickIds: row.tools.map((t) => t.toolId),
      };
    }

    request.principal = principal;
    request.mcpProject = project;
    request.mcpToolset = toolset;
    const store = RequestContext.get();
    if (store) {
      store.principal = principal;
      store.workspaceId = principal.workspaceId;
    }
    return true;
  }
}
