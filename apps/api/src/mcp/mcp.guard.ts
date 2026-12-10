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

/** The project an MCP request addresses, resolved once by the guard. */
export interface McpProject {
  id: string;
  workspaceId: string;
  name: string;
  description: string | null;
  toolsVersion: number;
}

export type McpRequest = AuthenticatedRequest & {
  principal?: ApiKeyPrincipal;
  mcpProject?: McpProject;
};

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
 *    answer whether it doesn't exist or isn't in scope).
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
      },
    });
    if (!project) throw new AppException('NOT_FOUND', { message: 'Project not found' });

    request.principal = principal;
    request.mcpProject = project;
    const store = RequestContext.get();
    if (store) {
      store.principal = principal;
      store.workspaceId = principal.workspaceId;
    }
    return true;
  }
}
