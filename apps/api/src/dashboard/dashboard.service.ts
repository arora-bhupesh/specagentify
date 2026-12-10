import { Injectable } from '@nestjs/common';
import type { Prisma } from '@specagentify/database';
import {
  type Attention,
  type Dashboard,
  type Onboarding,
  type OnboardingStepId,
  onboardingStepIds,
} from '@specagentify/shared';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { PrismaService } from '../prisma/prisma.service';

const DAY_MS = 86_400_000;
const FAILED_WINDOW_DAYS = 7;
const EXPIRING_WITHIN_DAYS = 14;

const liveProject = { project: { deletedAt: null } } as const;

/**
 * The dashboard's derived state (S16): the first-run checklist and the
 * "needs attention" counts. Every query is an indexed `exists` or `count`
 * scoped to the workspace.
 */
@Injectable()
export class DashboardService {
  constructor(private readonly prisma: PrismaService) {}

  async get(context: WorkspaceContext): Promise<Dashboard> {
    const [onboarding, attention] = await Promise.all([
      this.onboarding(context),
      this.attention(context),
    ]);
    return { onboarding, attention };
  }

  /**
   * Once every step was done, the workspace remembers it: activity retention
   * deletes the calls that proved steps 4 and 6, and a finished account must
   * not see the checklist again.
   */
  private async onboarding(context: WorkspaceContext): Promise<Onboarding> {
    const workspaceId = context.workspaceId;
    const workspace = await this.prisma.workspace.findUnique({
      where: { id: workspaceId },
      select: { onboardingCompletedAt: true },
    });
    if (workspace?.onboardingCompletedAt) {
      return {
        steps: onboardingStepIds.map((id) => ({ id, done: true })),
        complete: true,
        project: await this.newestProject(workspaceId),
      };
    }
    const now = new Date();
    const exists = (row: unknown): boolean => row !== null;
    const [project, environment, tool, authProfile, okCall, apiKey, mcpCall] =
      await Promise.all([
        this.newestProject(workspaceId),
        this.prisma.projectEnvironment.findFirst({
          where: { workspaceId, ...liveProject },
          select: { id: true },
        }),
        this.prisma.tool.findFirst({
          where: { workspaceId, ...liveProject },
          select: { id: true },
        }),
        this.prisma.upstreamAuthProfile.findFirst({
          where: { workspaceId, isActive: true, ...liveProject },
          select: { id: true },
        }),
        this.prisma.toolInvocation.findFirst({
          where: { workspaceId, ok: true },
          select: { id: true },
        }),
        this.prisma.apiKey.findFirst({
          where: {
            workspaceId,
            revokedAt: null,
            OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
          },
          select: { id: true },
        }),
        this.prisma.toolInvocation.findFirst({
          where: { workspaceId, ok: true, caller: 'MCP' },
          select: { id: true },
        }),
      ]);
    // A successful call proves upstream auth works, or that none is needed.
    const done: Record<OnboardingStepId, boolean> = {
      project: exists(project),
      environment: exists(environment),
      tools: exists(tool),
      auth: exists(authProfile) || exists(okCall),
      apiKey: exists(apiKey),
      mcpCall: exists(mcpCall),
    };
    const steps = onboardingStepIds.map((id) => ({ id, done: done[id] }));
    const complete = steps.every((s) => s.done);
    if (complete) {
      // Conditional: concurrent requests keep the first timestamp.
      await this.prisma.workspace.updateMany({
        where: { id: workspaceId, onboardingCompletedAt: null },
        data: { onboardingCompletedAt: now },
      });
    }
    return { steps, complete, project };
  }

  private newestProject(workspaceId: string) {
    return this.prisma.project.findFirst({
      where: { workspaceId, deletedAt: null },
      orderBy: { createdAt: 'desc' },
      select: { slug: true, name: true },
    });
  }

  private async attention(context: WorkspaceContext): Promise<Attention> {
    const workspaceId = context.workspaceId;
    const now = Date.now();
    const keyScope: Prisma.ApiKeyWhereInput | null = contextCan(
      context,
      'apikeys:manage',
    )
      ? {}
      : contextCan(context, 'apikeys:manage:own')
        ? { createdById: context.principal.userId }
        : null;
    const [failedOperations, reviewRequiredTools, expiringKeys] = await Promise.all([
      this.prisma.operation.count({
        where: {
          workspaceId,
          status: 'FAILED',
          finishedAt: { gte: new Date(now - FAILED_WINDOW_DAYS * DAY_MS) },
        },
      }),
      this.prisma.tool.count({
        where: { workspaceId, reviewRequired: true, ...liveProject },
      }),
      keyScope === null
        ? Promise.resolve(null)
        : this.prisma.apiKey.count({
            where: {
              ...keyScope,
              workspaceId,
              revokedAt: null,
              expiresAt: {
                gt: new Date(now),
                lte: new Date(now + EXPIRING_WITHIN_DAYS * DAY_MS),
              },
            },
          }),
    ]);
    return { failedOperations, reviewRequiredTools, expiringKeys };
  }
}
