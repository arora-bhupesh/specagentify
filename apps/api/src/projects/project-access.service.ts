import { Injectable } from '@nestjs/common';
import type { Project as ProjectRow } from '@specagentify/database';
import {
  type Permission,
  permissionDeniedReason,
  projectSlugSchema,
} from '@specagentify/shared';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { PrismaService } from '../prisma/prisma.service';

export function projectNotFound(): AppException {
  return new AppException('NOT_FOUND', {
    message: 'Project not found',
    hint: 'Check the project slug, or look in the trash if it was deleted.',
  });
}

/**
 * The single entry point for loading a project on behalf of a caller. Every
 * module that works on project-owned data (tools, keys, activity, …) goes
 * through here: workspace scoping and the permission check can't be skipped.
 */
@Injectable()
export class ProjectAccessService {
  constructor(private readonly prisma: PrismaService) {}

  async requireProject(
    context: WorkspaceContext,
    slug: string,
    permission: Permission = 'workspace:read',
    options: { deleted?: boolean } = {},
  ): Promise<ProjectRow> {
    // Defense in depth: the guard already checked the route's permission.
    if (!contextCan(context, permission)) {
      throw new AppException('FORBIDDEN', {
        message: permissionDeniedReason(permission),
      });
    }
    if (!projectSlugSchema.safeParse(slug).success) throw projectNotFound();

    const project = await this.prisma.project.findFirst({
      where: {
        workspaceId: context.workspaceId,
        slug,
        deletedAt: options.deleted ? { not: null } : null,
      },
    });
    if (!project) throw projectNotFound();
    return project;
  }
}
