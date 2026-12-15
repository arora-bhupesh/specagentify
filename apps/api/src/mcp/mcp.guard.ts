import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ApiKeyAuthService, ApiKeyRejected } from '../api-keys/api-key-auth.service';
import {
  AgentTokenRejected,
  JwtVerifierService,
  type VerifiedAgentToken,
} from '../auth/jwt-verifier.service';
import type { AgentPrincipal, AuthenticatedRequest } from '../auth/principal';
import { AppException } from '../common/errors/app-exception';
import { RequestContext } from '../common/request-context/request-context';
import { type AppEnv, resolvePublicApiUrl } from '../config/env';
import {
  type GrantFailure,
  GrantRejected,
  McpGrantsService,
} from '../mcp-grants/mcp-grants.service';
import { PrismaService } from '../prisma/prisma.service';
import {
  bearerChallenge,
  isMcpSlug,
  mcpResourceUrl,
  resourceMetadataUrl,
} from './oauth-resource';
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
  principal?: AgentPrincipal;
  mcpProject?: McpProject;
  /** Set on `/mcp/:projectSlug/:toolsetSlug` (S20). */
  mcpToolset?: McpToolset;
};

/** One answer for "doesn't exist" and "not yours", so scope can't be probed. */
const notFound = () => new AppException('NOT_FOUND', { message: 'Project not found' });

/** What a signed-in app (S19) is told when its grant doesn't cover a request. */
const GRANT_MESSAGES: Record<
  GrantFailure | 'OUT_OF_SCOPE',
  { message: string; hint: string }
> = {
  NO_GRANT: {
    message: 'This app isn’t connected to a SpecAgentify workspace',
    hint: 'Sign the app out under Account → Security, then connect it again.',
  },
  WORKSPACE_GONE: {
    message: 'The workspace this app was connected to no longer exists',
    hint: 'Sign the app out under Account → Security, then connect it again.',
  },
  ACCESS_LOST: {
    message: 'You no longer have access to the workspace this app was connected to',
    hint: 'Ask a workspace owner or admin for access, then connect the app again.',
  },
  MFA_REQUIRED: {
    message: 'This workspace requires two-factor authentication',
    hint: 'Sign in with your second factor, then connect the app again.',
  },
  PROJECT_GONE: {
    message: 'The project this app was connected to was deleted',
    hint: 'Disconnect the app under API keys → Connected apps, then connect it again.',
  },
  OUT_OF_SCOPE: {
    message: 'This app was connected to a different project or toolset',
    hint: 'Disconnect the app under API keys → Connected apps, then connect it again and pick this one.',
  },
};

/**
 * `/mcp/:projectSlug` access, in order (S11, S19):
 * 1. `Origin`, when sent, must be allowlisted (DNS-rebinding defence) → 403;
 * 2. a valid agent API key, or (S19, when enabled) an OAuth access token a
 *    person issued to an MCP client → 401 with an OAuth challenge;
 * 3. an OAuth token also needs a live grant (consent screen) → 403, never
 *    401: the client would re-run sign-in, which Supabase approves silently
 *    after the first consent, and loop;
 * 4. the slug must name a live project the caller may reach → 404 for keys
 *    (exists or not, same answer), 403 for a signed-in app (its person can
 *    see the grant anyway, and the hint says how to fix it);
 * 5. (S20) a caller limited to a toolset reaches only that toolset endpoint.
 */
@Injectable()
export class McpGuard implements CanActivate {
  private readonly logger = new Logger(McpGuard.name);
  private readonly allowedOrigins: ReadonlySet<string>;
  private readonly oauthEnabled: boolean;
  private readonly publicApiUrl: string;

  constructor(
    private readonly auth: ApiKeyAuthService,
    private readonly grants: McpGrantsService,
    private readonly jwt: JwtVerifierService,
    private readonly prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.allowedOrigins = new Set(config.get('MCP_ALLOWED_ORIGINS', { infer: true }));
    this.oauthEnabled = config.get('MCP_OAUTH_ENABLED', { infer: true });
    this.publicApiUrl = resolvePublicApiUrl({
      PUBLIC_API_URL: config.get('PUBLIC_API_URL', { infer: true }),
      PORT: config.get('PORT', { infer: true }),
    });
  }

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<McpRequest>();
    const origin = request.headers.origin;
    if (origin !== undefined && !this.allowedOrigins.has(origin)) {
      throw new AppException('FORBIDDEN', {
        message: 'This origin may not call the MCP server',
      });
    }

    const principal = await this.authenticate(request);
    const scopeError = () =>
      principal.kind === 'oauth' ? grantForbidden('OUT_OF_SCOPE') : notFound();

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
    if (!project) throw scopeError();

    const allowed =
      principal.projects.find((p) => p.projectId === project.id)?.toolsetIds ?? null;
    const toolsetSlug = request.params.toolsetSlug;
    let toolset: McpToolset | undefined;
    if (toolsetSlug === undefined) {
      if (allowed !== null) throw scopeError();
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
      if (!row) throw scopeError();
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

  /** An API key (unchanged since S10) or, when enabled, a client's OAuth token. */
  private async authenticate(request: McpRequest): Promise<AgentPrincipal> {
    const bearer = /^Bearer\s+(\S+)$/i.exec(request.headers.authorization ?? '')?.[1];
    const isOAuth =
      this.oauthEnabled && bearer !== undefined && !looksLikeApiKey(bearer);
    if (!isOAuth) {
      try {
        return await this.auth.authenticate(
          request.headers.authorization,
          request.ip ?? null,
        );
      } catch (error) {
        if (error instanceof ApiKeyRejected) {
          this.logger.warn(`MCP API key refused (${error.reason})`);
          throw this.unauthenticated(request, 'API_KEY_INVALID');
        }
        throw error;
      }
    }

    let token: VerifiedAgentToken;
    try {
      token = await this.jwt.verifyAgentToken(bearer);
    } catch (error) {
      if (error instanceof AgentTokenRejected) {
        const level = error.reason === 'TOKEN_EXPIRED' ? 'debug' : 'warn';
        this.logger[level](`MCP OAuth token refused (${error.reason})`);
        throw this.unauthenticated(request, 'UNAUTHENTICATED', 'invalid_token');
      }
      throw error;
    }
    try {
      return await this.grants.authenticate(token);
    } catch (error) {
      if (error instanceof GrantRejected) {
        this.logger.warn(`MCP OAuth grant refused (${error.reason})`);
        throw grantForbidden(error.reason);
      }
      throw error;
    }
  }

  /** 401 with the OAuth challenge pointing at this resource's metadata (S19). */
  private unauthenticated(
    request: McpRequest,
    code: 'API_KEY_INVALID' | 'UNAUTHENTICATED',
    error?: string,
  ): AppException {
    const metadata = this.oauthEnabled ? this.metadataUrl(request) : undefined;
    return new AppException(code, {
      ...(code === 'UNAUTHENTICATED' ? { message: 'Invalid or expired token' } : {}),
      headers: { 'WWW-Authenticate': bearerChallenge(metadata, error) },
    });
  }

  private metadataUrl(request: McpRequest): string | undefined {
    const { projectSlug, toolsetSlug } = request.params ?? {};
    if (!isMcpSlug(projectSlug)) return undefined;
    if (toolsetSlug !== undefined && !isMcpSlug(toolsetSlug)) return undefined;
    return resourceMetadataUrl(
      mcpResourceUrl(this.publicApiUrl, projectSlug, toolsetSlug),
    );
  }
}

/** API keys have a fixed prefix; anything else is treated as an OAuth token. */
function looksLikeApiKey(bearer: string): boolean {
  return bearer.startsWith('sa_');
}

function grantForbidden(reason: GrantFailure | 'OUT_OF_SCOPE'): AppException {
  return new AppException('FORBIDDEN', GRANT_MESSAGES[reason]);
}
