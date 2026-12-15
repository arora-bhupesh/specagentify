import { Injectable, Logger } from '@nestjs/common';
import { Prisma } from '@specagentify/database';
import {
  accessOf,
  can,
  capabilitiesFor,
  type createMcpGrantSchema,
  type McpGrant,
} from '@specagentify/shared';
import { z } from 'zod';
import type { OAuthPrincipal } from '../auth/principal';
import type { VerifiedAgentToken } from '../auth/jwt-verifier.service';
import { AuditService } from '../audit/audit.service';
import { AppException } from '../common/errors/app-exception';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { PrismaService } from '../prisma/prisma.service';
import { requiresMfa } from '../workspaces/workspace-resolver.service';

type Tx = Prisma.TransactionClient;

/** Why a signed-in client was refused; the MCP guard turns it into a 403. */
export type GrantFailure =
  'NO_GRANT' | 'WORKSPACE_GONE' | 'ACCESS_LOST' | 'MFA_REQUIRED' | 'PROJECT_GONE';

export class GrantRejected extends Error {
  constructor(readonly reason: GrantFailure) {
    super(`MCP grant rejected: ${reason}`);
    this.name = 'GrantRejected';
  }
}

const LAST_USED_THROTTLE_MS = 60_000;

const grantInclude = {
  project: { select: { id: true, slug: true, name: true } },
  toolset: { select: { id: true, slug: true, name: true } },
} satisfies Prisma.McpGrantInclude;

type GrantRow = Prisma.McpGrantGetPayload<{ include: typeof grantInclude }>;

const grantNotFound = () =>
  new AppException('NOT_FOUND', { message: 'Connected app not found' });

/**
 * OAuth grants for MCP clients (S19). The Supabase token says who is calling
 * and through which client; the grant (approved on our consent screen) says
 * what it may reach. `McpGrant` is deliberately not a tenant-guarded model,
 * like `ApiKey`: `authenticate` can't know the workspace yet. Every other
 * query here is scoped to a workspace by hand.
 */
@Injectable()
export class McpGrantsService {
  private readonly logger = new Logger(McpGrantsService.name);
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly audit: AuditService,
  ) {}

  /**
   * The active grant behind a verified client token, re-checked on every
   * request (no caching): revocation, membership, role and MFA policy all
   * apply on the next call.
   */
  async authenticate(token: VerifiedAgentToken): Promise<OAuthPrincipal> {
    const grant = await this.prisma.mcpGrant.findFirst({
      where: { userId: token.userId, clientId: token.clientId, revokedAt: null },
      include: {
        workspace: { select: { deletedAt: true, settings: true } },
        project: { select: { deletedAt: true } },
      },
    });
    if (!grant) throw new GrantRejected('NO_GRANT');
    if (grant.workspace.deletedAt) throw new GrantRejected('WORKSPACE_GONE');
    const membership = await this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: grant.workspaceId, userId: token.userId },
      },
      select: { role: true },
    });
    if (!membership || !can(membership.role, 'apikeys:manage:own')) {
      throw new GrantRejected('ACCESS_LOST');
    }
    if (requiresMfa(grant.workspace.settings) && token.aal !== 'aal2') {
      throw new GrantRejected('MFA_REQUIRED');
    }
    if (grant.project.deletedAt) throw new GrantRejected('PROJECT_GONE');

    this.touch(grant.id, grant.workspaceId);
    return {
      kind: 'oauth',
      grantId: grant.id,
      userId: grant.userId,
      clientId: grant.clientId,
      clientName: grant.clientName,
      workspaceId: grant.workspaceId,
      projects: [
        {
          projectId: grant.projectId,
          environmentId: null,
          toolsetIds: grant.toolsetId ? [grant.toolsetId] : null,
        },
      ],
      capabilities: grant.capabilities,
      expiresAt: token.expiresAt,
    };
  }

  async list(context: WorkspaceContext): Promise<McpGrant[]> {
    const rows = await this.prisma.mcpGrant.findMany({
      where: { ...this.visible(context), revokedAt: null },
      include: grantInclude,
      orderBy: [{ createdAt: 'desc' }, { id: 'desc' }],
      take: 200,
    });
    return this.views(rows);
  }

  /**
   * Called by the consent page before it approves the authorization. A
   * person has one active grant per client, so connecting again (in any
   * workspace) replaces the old one.
   */
  async create(
    context: WorkspaceContext,
    body: z.output<typeof createMcpGrantSchema>,
  ): Promise<McpGrant> {
    const userId = context.principal.userId;
    try {
      const row = await this.prisma.$transaction(async (tx) => {
        const project = await tx.project.findFirst({
          where: {
            id: body.projectId,
            workspaceId: context.workspaceId,
            deletedAt: null,
          },
          select: { id: true },
        });
        if (!project) {
          throw new AppException('NOT_FOUND', { message: 'Project not found' });
        }
        if (body.toolsetId) {
          const toolset = await tx.toolset.findFirst({
            where: {
              id: body.toolsetId,
              projectId: project.id,
              workspaceId: context.workspaceId,
            },
            select: { id: true },
          });
          if (!toolset) {
            throw new AppException('NOT_FOUND', { message: 'Toolset not found' });
          }
        }

        const previous = await tx.mcpGrant.findMany({
          where: { userId, clientId: body.clientId, revokedAt: null },
          include: grantInclude,
        });
        if (previous.length > 0) {
          await tx.mcpGrant.updateMany({
            where: { id: { in: previous.map((g) => g.id) }, revokedAt: null },
            data: { revokedAt: new Date() },
          });
          for (const old of previous) {
            // Each audit row lands in the grant's own workspace.
            await this.record(tx, old.workspaceId, 'mcp_grant.revoked', old, {
              reason: 'replaced',
            });
          }
        }

        const created = await tx.mcpGrant.create({
          data: {
            workspaceId: context.workspaceId,
            userId,
            clientId: body.clientId,
            clientName: body.clientName,
            projectId: project.id,
            toolsetId: body.toolsetId ?? null,
            capabilities: capabilitiesFor(body.access),
          },
          include: grantInclude,
        });
        await this.record(tx, context.workspaceId, 'mcp_grant.created', created, {});
        return created;
      });
      return (await this.views([row]))[0]!;
    } catch (error) {
      // Two consents for the same client at once: the partial unique index wins.
      if (
        error instanceof Prisma.PrismaClientKnownRequestError &&
        error.code === 'P2002'
      ) {
        throw new AppException('CONFLICT', {
          message: 'This app is being connected in another tab. Try again.',
        });
      }
      throw error;
    }
  }

  async revoke(context: WorkspaceContext, id: string): Promise<void> {
    if (!z.uuid().safeParse(id).success) throw grantNotFound();
    await this.prisma.$transaction(async (tx) => {
      const row = await tx.mcpGrant.findFirst({
        where: { id, ...this.visible(context), revokedAt: null },
        include: grantInclude,
      });
      if (!row) throw grantNotFound();
      await tx.mcpGrant.updateMany({
        where: { id: row.id, workspaceId: context.workspaceId, revokedAt: null },
        data: { revokedAt: new Date() },
      });
      await this.record(tx, context.workspaceId, 'mcp_grant.revoked', row, {});
    });
  }

  /** Waits for pending last-used writes (tests). */
  async flushPending(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  // --- helpers ---------------------------------------------------------------

  /** Editors see their own grants; `apikeys:manage` sees everyone's. */
  private visible(context: WorkspaceContext): Prisma.McpGrantWhereInput {
    return contextCan(context, 'apikeys:manage')
      ? { workspaceId: context.workspaceId }
      : { workspaceId: context.workspaceId, userId: context.principal.userId };
  }

  private async views(rows: GrantRow[]): Promise<McpGrant[]> {
    const userIds = [...new Set(rows.map((row) => row.userId))];
    const users = userIds.length
      ? await this.prisma.user.findMany({
          where: { id: { in: userIds } },
          select: { id: true, email: true },
        })
      : [];
    const emails = new Map(users.map((u) => [u.id, u.email]));
    return rows.map((row) => ({
      id: row.id,
      clientId: row.clientId,
      clientName: row.clientName,
      user: { id: row.userId, email: emails.get(row.userId) ?? null },
      project: row.project,
      toolset: row.toolset,
      access: accessOf(row.capabilities),
      lastUsedAt: row.lastUsedAt?.toISOString() ?? null,
      createdAt: row.createdAt.toISOString(),
    }));
  }

  private async record(
    tx: Tx,
    workspaceId: string,
    action: 'mcp_grant.created' | 'mcp_grant.revoked',
    row: GrantRow,
    extra: Record<string, unknown>,
  ): Promise<void> {
    await this.audit.record(
      {
        action,
        workspaceId,
        target: { type: 'mcp_grant', id: row.id },
        metadata: {
          client: row.clientName,
          clientId: row.clientId,
          userId: row.userId,
          project: row.project.slug,
          toolset: row.toolset?.slug ?? null,
          access: accessOf(row.capabilities),
          ...extra,
        },
      },
      tx,
    );
  }

  /** At most one write per grant per minute; failures are logged, never thrown. */
  private touch(grantId: string, workspaceId: string): void {
    const threshold = new Date(Date.now() - LAST_USED_THROTTLE_MS);
    const write = this.prisma.mcpGrant
      .updateMany({
        where: {
          id: grantId,
          workspaceId,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: threshold } }],
        },
        data: { lastUsedAt: new Date() },
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not record grant use: ${(error as Error).message}`);
      });
    this.pending.add(write);
    void write.finally(() => this.pending.delete(write));
  }
}
