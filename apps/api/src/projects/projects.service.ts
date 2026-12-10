import { SecretBoxService } from '../common/crypto/secret-box.service';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type Prisma } from '@specagentify/database';
import {
  type ChangeProjectSlugInput,
  createEnvironmentSchema,
  type createProjectSchema,
  MAX_PROJECTS_PER_WORKSPACE,
  type Page,
  type Project,
  type ProjectDetail,
  type ProjectListQuery,
  slugify,
  type updateProjectSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import type { AppEnv } from '../config/env';
import { AppException } from '../common/errors/app-exception';
import { keysetArgs, toPage } from '../common/pagination/keyset';
import { isUniqueViolation } from '../common/prisma-errors';
import { PrismaService } from '../prisma/prisma.service';
import { assertBaseUrlAllowed } from './environment-rules';
import { ProjectAccessService, projectNotFound } from './project-access.service';
import {
  parseProjectSettings,
  RESTORE_WINDOW_MS,
  toProject,
  toProjectDetail,
} from './project.mapper';

type CreateProject = z.output<typeof createProjectSchema>;
type UpdateProject = z.output<typeof updateProjectSchema>;
type Tx = Prisma.TransactionClient;

const withEnvironments = { environments: true } as const;

function slugTaken(field = 'slug'): AppException {
  return new AppException('CONFLICT', {
    message: 'Another project already uses this slug',
    hint: 'Choose a different slug. Projects in the trash keep their slug until purged.',
    details: {
      fieldErrors: { [field]: ['Already used by another project'] },
      formErrors: [],
    },
  });
}

@Injectable()
export class ProjectsService {
  private readonly isProduction: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly secretBox: SecretBoxService,
    config: ConfigService<AppEnv, true>,
  ) {
    this.isProduction = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  async list(
    context: WorkspaceContext,
    query: ProjectListQuery,
  ): Promise<Page<Project>> {
    const page = keysetArgs({
      sortField: 'name',
      direction: 'asc',
      limit: query.limit,
      cursor: query.cursor,
    });
    const filters: Prisma.ProjectWhereInput[] = [];
    if (page.where) filters.push(page.where as Prisma.ProjectWhereInput);
    if (query.q) {
      filters.push({
        OR: [
          { name: { contains: query.q, mode: 'insensitive' } },
          { slug: { contains: query.q.toLowerCase() } },
        ],
      });
    }
    const rows = await this.prisma.project.findMany({
      where: { workspaceId: context.workspaceId, deletedAt: null, AND: filters },
      include: withEnvironments,
      orderBy: page.orderBy as Prisma.ProjectOrderByWithRelationInput[],
      take: page.take,
    });
    const result = toPage(rows, query.limit, (row) => row.name);
    return { items: result.items.map(toProject), nextCursor: result.nextCursor };
  }

  /** Deleted projects still inside the restore window, newest first. */
  async trash(context: WorkspaceContext): Promise<Project[]> {
    const rows = await this.prisma.project.findMany({
      where: {
        workspaceId: context.workspaceId,
        deletedAt: { gte: new Date(Date.now() - RESTORE_WINDOW_MS) },
      },
      include: withEnvironments,
      orderBy: [{ deletedAt: 'desc' }, { id: 'desc' }],
      take: MAX_PROJECTS_PER_WORKSPACE,
    });
    return rows.map(toProject);
  }

  async get(context: WorkspaceContext, slug: string): Promise<ProjectDetail> {
    const project = await this.access.requireProject(context, slug);
    return this.detail(context, project.id);
  }

  async create(
    context: WorkspaceContext,
    input: CreateProject,
  ): Promise<ProjectDetail> {
    const explicitSlug = input.slug !== undefined;
    const environment = input.environment
      ? createEnvironmentSchema.parse(input.environment)
      : undefined;
    if (environment) {
      assertBaseUrlAllowed(
        environment.baseUrl,
        this.isProduction,
        'environment.baseUrl',
      );
    }

    const active = await this.prisma.project.count({
      where: { workspaceId: context.workspaceId, deletedAt: null },
    });
    if (active >= MAX_PROJECTS_PER_WORKSPACE) {
      throw new AppException('LIMIT_REACHED', {
        message: `A workspace can have up to ${MAX_PROJECTS_PER_WORKSPACE} projects`,
      });
    }

    const base = input.slug ?? slugify(input.name);
    const candidates = explicitSlug
      ? [base]
      : [base, ...[2, 3, 4, 5].map((n) => `${base.slice(0, 37)}-${n}`)];

    for (const slug of candidates) {
      try {
        const id = await this.prisma.$transaction(async (tx) => {
          await this.freeSlug(tx, context, slug);
          const project = await tx.project.create({
            data: {
              workspaceId: context.workspaceId,
              createdById: context.principal.userId,
              name: input.name,
              slug,
              description: input.description ?? null,
              environments: environment
                ? {
                    create: {
                      name: environment.name,
                      baseUrl: environment.baseUrl,
                      extraAllowedHosts: environment.extraAllowedHosts,
                      isDefault: true,
                    },
                  }
                : undefined,
            },
            select: { id: true },
          });
          await this.audit.record(
            {
              action: 'project.created',
              workspaceId: context.workspaceId,
              target: { type: 'Project', id: project.id },
              metadata: { slug, name: input.name },
            },
            tx,
          );
          return project.id;
        });
        return this.detail(context, id);
      } catch (error) {
        const taken = isUniqueViolation(error) || isSlugTaken(error);
        if (!taken) throw error;
        if (explicitSlug || slug === candidates[candidates.length - 1]) {
          throw slugTaken();
        }
      }
    }
    throw slugTaken();
  }

  async update(
    context: WorkspaceContext,
    slug: string,
    input: UpdateProject,
  ): Promise<ProjectDetail> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    if (project.version !== input.version) {
      throw await this.versionConflict(context, project.id);
    }

    const data: Prisma.ProjectUpdateManyMutationInput = {};
    const fields: string[] = [];
    if (input.name !== undefined) {
      data.name = input.name;
      fields.push('name');
    }
    if (input.description !== undefined) {
      data.description = input.description;
      fields.push('description');
    }
    if (input.toolNamePrefix !== undefined) {
      data.toolNamePrefix = input.toolNamePrefix;
      fields.push('toolNamePrefix');
    }
    if (input.settings !== undefined) {
      if (input.settings.encryptPayloads === true && !this.secretBox.isConfigured) {
        throw new AppException('ENCRYPTION_NOT_CONFIGURED');
      }
      data.settings = { ...parseProjectSettings(project.settings), ...input.settings };
      fields.push(...Object.keys(input.settings).map((key) => `settings.${key}`));
    }
    if (fields.length === 0) return this.detail(context, project.id);

    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({
        where: {
          id: project.id,
          workspaceId: context.workspaceId,
          version: input.version,
          deletedAt: null,
        },
        data: { ...data, version: { increment: 1 } },
      });
      if (count === 0) throw await this.versionConflict(context, project.id);
      await this.audit.record(
        {
          action: 'project.updated',
          workspaceId: context.workspaceId,
          target: { type: 'Project', id: project.id },
          metadata: { fields },
        },
        tx,
      );
    });
    return this.detail(context, project.id);
  }

  /** Soft delete. Restorable for 7 days (undo toast, trash view). */
  async remove(context: WorkspaceContext, slug: string): Promise<Project> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({
        where: { id: project.id, workspaceId: context.workspaceId, deletedAt: null },
        data: { deletedAt: new Date(), version: { increment: 1 } },
      });
      if (count === 0) throw projectNotFound();
      await this.audit.record(
        {
          action: 'project.deleted',
          workspaceId: context.workspaceId,
          target: { type: 'Project', id: project.id },
          metadata: { slug: project.slug },
        },
        tx,
      );
    });
    return toProject(await this.load(this.prisma, context, project.id));
  }

  async restore(context: WorkspaceContext, slug: string): Promise<ProjectDetail> {
    const project = await this.access.requireProject(context, slug, 'projects:write', {
      deleted: true,
    });
    if (
      !project.deletedAt ||
      project.deletedAt.getTime() + RESTORE_WINDOW_MS < Date.now()
    ) {
      throw new AppException('NOT_FOUND', {
        message: 'This project can no longer be restored',
        hint: 'Deleted projects can be restored for 7 days.',
      });
    }
    const active = await this.prisma.project.count({
      where: { workspaceId: context.workspaceId, deletedAt: null },
    });
    if (active >= MAX_PROJECTS_PER_WORKSPACE) {
      throw new AppException('LIMIT_REACHED', {
        message: `A workspace can have up to ${MAX_PROJECTS_PER_WORKSPACE} projects`,
      });
    }
    await this.prisma.$transaction(async (tx) => {
      const { count } = await tx.project.updateMany({
        where: {
          id: project.id,
          workspaceId: context.workspaceId,
          deletedAt: { not: null },
        },
        data: { deletedAt: null, version: { increment: 1 } },
      });
      if (count === 0) throw projectNotFound();
      await this.audit.record(
        {
          action: 'project.restored',
          workspaceId: context.workspaceId,
          target: { type: 'Project', id: project.id },
          metadata: { slug: project.slug },
        },
        tx,
      );
    });
    return this.detail(context, project.id);
  }

  /** The only way a slug changes. Audited; old URLs stop working. */
  async changeSlug(
    context: WorkspaceContext,
    slug: string,
    input: ChangeProjectSlugInput,
  ): Promise<ProjectDetail> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    if (project.version !== input.version) {
      throw await this.versionConflict(context, project.id);
    }
    if (input.slug === project.slug) return this.detail(context, project.id);

    try {
      await this.prisma.$transaction(async (tx) => {
        await this.freeSlug(tx, context, input.slug);
        const { count } = await tx.project.updateMany({
          where: {
            id: project.id,
            workspaceId: context.workspaceId,
            version: input.version,
            deletedAt: null,
          },
          data: { slug: input.slug, version: { increment: 1 } },
        });
        if (count === 0) throw await this.versionConflict(context, project.id);
        await this.audit.record(
          {
            action: 'project.slug_changed',
            workspaceId: context.workspaceId,
            target: { type: 'Project', id: project.id },
            metadata: { from: project.slug, to: input.slug },
          },
          tx,
        );
      });
    } catch (error) {
      if (isUniqueViolation(error) || isSlugTaken(error)) throw slugTaken();
      throw error;
    }
    return this.detail(context, project.id);
  }

  /**
   * Makes `slug` available: no-op when unused, purges a project whose restore
   * window has passed, otherwise reports the conflict.
   */
  private async freeSlug(
    tx: Tx,
    context: WorkspaceContext,
    slug: string,
  ): Promise<void> {
    const holder = await tx.project.findFirst({
      where: { workspaceId: context.workspaceId, slug },
      select: { id: true, deletedAt: true },
    });
    if (!holder) return;
    const expired =
      holder.deletedAt !== null &&
      holder.deletedAt.getTime() + RESTORE_WINDOW_MS < Date.now();
    if (!expired) throw new SlugTakenError();
    await tx.project.delete({
      where: { id_workspaceId: { id: holder.id, workspaceId: context.workspaceId } },
    });
  }

  private async versionConflict(
    context: WorkspaceContext,
    projectId: string,
  ): Promise<AppException> {
    const current = await this.prisma.project.findFirst({
      where: { id: projectId, workspaceId: context.workspaceId, deletedAt: null },
      include: withEnvironments,
    });
    if (!current) return projectNotFound();
    return new AppException('VERSION_CONFLICT', {
      details: { current: toProjectDetail(current) },
    });
  }

  private async detail(
    context: WorkspaceContext,
    projectId: string,
  ): Promise<ProjectDetail> {
    return toProjectDetail(await this.load(this.prisma, context, projectId));
  }

  private async load(client: Tx, context: WorkspaceContext, projectId: string) {
    const row = await client.project.findFirst({
      where: { id: projectId, workspaceId: context.workspaceId },
      include: withEnvironments,
    });
    if (!row) throw projectNotFound();
    return row;
  }
}

class SlugTakenError extends Error {}

function isSlugTaken(error: unknown): boolean {
  return error instanceof SlugTakenError;
}
