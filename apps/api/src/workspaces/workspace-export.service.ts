import { Injectable } from '@nestjs/common';
import type { WorkspaceContext } from '../authz/workspace-context';
import { PrismaService } from '../prisma/prisma.service';
import { aiAllowed, requiresMfa } from './workspace-settings';

export const WORKSPACE_EXPORT_FORMAT = 'specagentify.workspace-export.v1';

/*
 * Every object is built from an explicit select: a column added later is not
 * exported until someone adds it here. Never secrets (sealed values, hints,
 * key hashes), members, invites, activity or audit.
 */
const policySelect = {
  id: true,
  scope: true,
  projectId: true,
  toolId: true,
  kind: true,
  name: true,
  content: true,
  appliesTo: true,
  guardrail: true,
  priority: true,
  enabled: true,
} as const;

const hookSelect = {
  id: true,
  scope: true,
  projectId: true,
  toolId: true,
  phase: true,
  name: true,
  steps: true,
  appliesTo: true,
  priority: true,
  enabled: true,
} as const;

/**
 * Streams the workspace's configuration as one JSON document, a project at a
 * time, so a big workspace never sits in memory at once.
 */
@Injectable()
export class WorkspaceExportService {
  constructor(private readonly prisma: PrismaService) {}

  async *export(context: WorkspaceContext): AsyncGenerator<string> {
    const workspaceId = context.workspaceId;
    const workspace = await this.prisma.workspace.findUniqueOrThrow({
      where: { id: workspaceId },
      select: { name: true, slug: true, settings: true },
    });
    const [policies, hooks] = await Promise.all([
      this.prisma.policy.findMany({
        where: { workspaceId, scope: 'ACCOUNT' },
        select: policySelect,
        orderBy: { createdAt: 'asc' },
      }),
      this.prisma.hook.findMany({
        where: { workspaceId, scope: 'ACCOUNT' },
        select: hookSelect,
        orderBy: { createdAt: 'asc' },
      }),
    ]);
    const head = {
      format: WORKSPACE_EXPORT_FORMAT,
      exportedAt: new Date().toISOString(),
      workspace: {
        name: workspace.name,
        slug: workspace.slug,
        settings: {
          requireMfa: requiresMfa(workspace.settings),
          aiEnrichment: aiAllowed(workspace.settings),
        },
      },
      policies,
      hooks,
    };
    const opening = JSON.stringify(head);
    yield `${opening.slice(0, -1)},"projects":[`;

    const projects = await this.prisma.project.findMany({
      where: { workspaceId, deletedAt: null },
      select: { id: true },
      orderBy: { createdAt: 'asc' },
    });
    for (const [index, { id }] of projects.entries()) {
      const project = await this.project(workspaceId, id);
      yield `${index === 0 ? '' : ','}${JSON.stringify(project)}`;
    }
    yield ']}';
  }

  private async project(workspaceId: string, projectId: string) {
    const where = { workspaceId, projectId };
    const [project, environments, tools, toolsets, authProfiles, policies, hooks] =
      await Promise.all([
        this.prisma.project.findFirstOrThrow({
          where: { id: projectId, workspaceId },
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            toolNamePrefix: true,
            settings: true,
          },
        }),
        this.prisma.projectEnvironment.findMany({
          where,
          select: {
            id: true,
            name: true,
            baseUrl: true,
            extraAllowedHosts: true,
            isDefault: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.tool.findMany({
          where,
          select: {
            id: true,
            source: true,
            canonicalName: true,
            wireName: true,
            method: true,
            canonicalPath: true,
            base: true,
            enrichment: true,
            overrides: true,
            manualDefinition: true,
            enabled: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.toolset.findMany({
          where,
          select: {
            id: true,
            name: true,
            slug: true,
            description: true,
            instructions: true,
            rules: true,
            tools: { select: { toolId: true } },
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.upstreamAuthProfile.findMany({
          where,
          // Never secretSealed or secretHint.
          select: {
            id: true,
            name: true,
            type: true,
            config: true,
            toolId: true,
            environmentId: true,
            isActive: true,
          },
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.policy.findMany({
          where: { ...where, scope: { not: 'ACCOUNT' } },
          select: policySelect,
          orderBy: { createdAt: 'asc' },
        }),
        this.prisma.hook.findMany({
          where: { ...where, scope: { not: 'ACCOUNT' } },
          select: hookSelect,
          orderBy: { createdAt: 'asc' },
        }),
      ]);
    return {
      ...project,
      environments,
      tools,
      toolsets: toolsets.map(({ tools: members, ...toolset }) => ({
        ...toolset,
        toolIds: members.map((m) => m.toolId),
      })),
      authProfiles,
      policies,
      hooks,
    };
  }
}
