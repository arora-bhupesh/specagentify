import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Prisma, ProjectEnvironment } from '@specagentify/database';
import {
  type createEnvironmentSchema,
  type Environment,
  MAX_ENVIRONMENTS_PER_PROJECT,
  type updateEnvironmentSchema,
} from '@specagentify/shared';
import type { z } from 'zod';
import { AuditService } from '../audit/audit.service';
import type { WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { isUniqueViolation } from '../common/prisma-errors';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { assertBaseUrlAllowed, hostOf } from './environment-rules';
import { ProjectAccessService } from './project-access.service';
import { ProjectEgressPolicy } from './project-egress.policy';
import { sortEnvironments, toEnvironment } from './project.mapper';

type CreateEnvironment = z.output<typeof createEnvironmentSchema>;
type UpdateEnvironment = z.output<typeof updateEnvironmentSchema>;
type Tx = Prisma.TransactionClient;

function environmentNotFound(): AppException {
  return new AppException('NOT_FOUND', { message: 'Environment not found' });
}

function nameTaken(): AppException {
  return new AppException('CONFLICT', {
    message: 'This project already has an environment with that name',
    details: {
      fieldErrors: { name: ['Already used in this project'] },
      formErrors: [],
    },
  });
}

/**
 * Environments are the project's base URLs and, together, its egress
 * allowlist. Every change invalidates the allowlist cache and is audited
 * (where requests go is security relevant).
 */
@Injectable()
export class EnvironmentsService {
  private readonly isProduction: boolean;

  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly audit: AuditService,
    private readonly egress: ProjectEgressPolicy,
    config: ConfigService<AppEnv, true>,
  ) {
    this.isProduction = config.get('NODE_ENV', { infer: true }) === 'production';
  }

  async list(context: WorkspaceContext, slug: string): Promise<Environment[]> {
    const project = await this.access.requireProject(context, slug);
    const rows = await this.prisma.projectEnvironment.findMany({
      where: { workspaceId: context.workspaceId, projectId: project.id },
    });
    return sortEnvironments(rows).map(toEnvironment);
  }

  async create(
    context: WorkspaceContext,
    slug: string,
    input: CreateEnvironment,
  ): Promise<Environment> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    assertBaseUrlAllowed(input.baseUrl, this.isProduction);

    try {
      const created = await this.prisma.$transaction(async (tx) => {
        const existing = await tx.projectEnvironment.count({
          where: { workspaceId: context.workspaceId, projectId: project.id },
        });
        if (existing >= MAX_ENVIRONMENTS_PER_PROJECT) {
          throw new AppException('LIMIT_REACHED', {
            message: `A project can have up to ${MAX_ENVIRONMENTS_PER_PROJECT} environments`,
          });
        }
        const isDefault = input.isDefault ?? existing === 0;
        if (isDefault) await this.clearDefault(tx, context, project.id);
        const row = await tx.projectEnvironment.create({
          data: {
            workspaceId: context.workspaceId,
            projectId: project.id,
            name: input.name,
            baseUrl: input.baseUrl,
            extraAllowedHosts: unique(input.extraAllowedHosts),
            isDefault,
          },
        });
        await this.audit.record(
          {
            action: 'environment.created',
            workspaceId: context.workspaceId,
            target: { type: 'ProjectEnvironment', id: row.id },
            metadata: {
              projectId: project.id,
              name: row.name,
              host: hostOf(row.baseUrl),
              extraAllowedHosts: row.extraAllowedHosts,
              isDefault,
            },
          },
          tx,
        );
        return row;
      });
      return toEnvironment(created);
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    } finally {
      this.egress.invalidate(project.id);
    }
  }

  async update(
    context: WorkspaceContext,
    slug: string,
    environmentId: string,
    input: UpdateEnvironment,
  ): Promise<Environment> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    const current = await this.requireEnvironment(context, project.id, environmentId);
    if (current.version !== input.version) {
      throw this.versionConflict(current);
    }
    if (input.baseUrl !== undefined)
      assertBaseUrlAllowed(input.baseUrl, this.isProduction);

    const data: Prisma.ProjectEnvironmentUpdateManyMutationInput = {};
    const fields: string[] = [];
    if (input.name !== undefined) {
      data.name = input.name;
      fields.push('name');
    }
    if (input.baseUrl !== undefined) {
      data.baseUrl = input.baseUrl;
      fields.push('baseUrl');
    }
    if (input.extraAllowedHosts !== undefined) {
      data.extraAllowedHosts = unique(input.extraAllowedHosts);
      fields.push('extraAllowedHosts');
    }
    const makeDefault = input.isDefault === true && !current.isDefault;
    if (makeDefault) {
      data.isDefault = true;
      fields.push('isDefault');
    }
    if (fields.length === 0) return toEnvironment(current);

    try {
      const updated = await this.prisma.$transaction(async (tx) => {
        if (makeDefault) await this.clearDefault(tx, context, project.id);
        const { count } = await tx.projectEnvironment.updateMany({
          where: {
            id: current.id,
            workspaceId: context.workspaceId,
            projectId: project.id,
            version: input.version,
          },
          data: { ...data, version: { increment: 1 } },
        });
        if (count === 0) {
          throw this.versionConflict(
            await this.requireEnvironment(context, project.id, environmentId),
          );
        }
        const row = await this.requireEnvironment(
          context,
          project.id,
          environmentId,
          tx,
        );
        await this.audit.record(
          {
            action: 'environment.updated',
            workspaceId: context.workspaceId,
            target: { type: 'ProjectEnvironment', id: row.id },
            metadata: {
              projectId: project.id,
              fields,
              ...(input.baseUrl !== undefined
                ? {
                    hostBefore: hostOf(current.baseUrl),
                    hostAfter: hostOf(row.baseUrl),
                  }
                : {}),
              ...(input.extraAllowedHosts !== undefined
                ? { extraAllowedHosts: row.extraAllowedHosts }
                : {}),
            },
          },
          tx,
        );
        return row;
      });
      return toEnvironment(updated);
    } catch (error) {
      if (isUniqueViolation(error)) throw nameTaken();
      throw error;
    } finally {
      this.egress.invalidate(project.id);
    }
  }

  async remove(
    context: WorkspaceContext,
    slug: string,
    environmentId: string,
  ): Promise<void> {
    const project = await this.access.requireProject(context, slug, 'projects:write');
    const current = await this.requireEnvironment(context, project.id, environmentId);

    try {
      await this.prisma.$transaction(async (tx) => {
        if (current.isDefault) {
          const others = await tx.projectEnvironment.count({
            where: {
              workspaceId: context.workspaceId,
              projectId: project.id,
              id: { not: current.id },
            },
          });
          if (others > 0) {
            throw new AppException('CONFLICT', {
              message: 'You cannot delete the default environment',
              hint: 'Make another environment the default first.',
            });
          }
        }
        // A key limited to this environment would otherwise silently fall back
        // to the project default (often production).
        const pinnedKeys = await tx.apiKeyProject.count({
          where: { workspaceId: context.workspaceId, environmentId: current.id },
        });
        if (pinnedKeys > 0) {
          throw new AppException('ENVIRONMENT_IN_USE', {
            details: { apiKeys: pinnedKeys },
          });
        }
        const { count } = await tx.projectEnvironment.deleteMany({
          where: {
            id: current.id,
            workspaceId: context.workspaceId,
            projectId: project.id,
          },
        });
        if (count === 0) throw environmentNotFound();
        await this.audit.record(
          {
            action: 'environment.deleted',
            workspaceId: context.workspaceId,
            target: { type: 'ProjectEnvironment', id: current.id },
            metadata: {
              projectId: project.id,
              name: current.name,
              host: hostOf(current.baseUrl),
            },
          },
          tx,
        );
      });
    } finally {
      this.egress.invalidate(project.id);
    }
  }

  private async requireEnvironment(
    context: WorkspaceContext,
    projectId: string,
    environmentId: string,
    client: Tx = this.prisma,
  ): Promise<ProjectEnvironment> {
    if (!/^[0-9a-f-]{36}$/i.test(environmentId)) throw environmentNotFound();
    const row = await client.projectEnvironment.findFirst({
      where: { id: environmentId, workspaceId: context.workspaceId, projectId },
    });
    if (!row) throw environmentNotFound();
    return row;
  }

  private async clearDefault(
    tx: Tx,
    context: WorkspaceContext,
    projectId: string,
  ): Promise<void> {
    await tx.projectEnvironment.updateMany({
      where: { workspaceId: context.workspaceId, projectId, isDefault: true },
      data: { isDefault: false, version: { increment: 1 } },
    });
  }

  private versionConflict(current: ProjectEnvironment): AppException {
    return new AppException('VERSION_CONFLICT', {
      details: { current: toEnvironment(current) },
    });
  }
}

function unique(values: string[]): string[] {
  return [...new Set(values)];
}
