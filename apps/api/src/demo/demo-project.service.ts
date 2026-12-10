import { lookup } from 'node:dns/promises';
import { isIP } from 'node:net';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { type DemoProject, permissionDeniedReason } from '@specagentify/shared';
import { contextCan, type WorkspaceContext } from '../authz/workspace-context';
import { AppException } from '../common/errors/app-exception';
import { isPublicAddress, stripBrackets } from '../common/net/address-policy';
import { type AppEnv, resolvePublicApiUrl } from '../config/env';
import { ImportsService } from '../imports/imports.service';
import { PrismaService } from '../prisma/prisma.service';
import { ProjectsService } from '../projects/projects.service';
import { DEMO_UPSTREAM_PATH, demoSpec } from './demo-spec';

export const DEMO_PROJECT_NAME = 'Demo bookshop';

type Lookup = (host: string) => Promise<string[]>;

const resolveAll: Lookup = async (host) =>
  (await lookup(host, { all: true })).map((entry) => entry.address);

/**
 * True when the execution engine may call `baseUrl`: SafeHttpClient refuses
 * loopback and private addresses unless OUTBOUND_ALLOW_PRIVATE is on, so the
 * name is resolved and checked by the same rule. A name that doesn't resolve
 * here is left for the tool call to report.
 */
export async function demoReachable(
  baseUrl: string,
  allowPrivate: boolean,
  resolve: Lookup = resolveAll,
): Promise<boolean> {
  if (allowPrivate) return true;
  const host = stripBrackets(new URL(baseUrl).hostname).toLowerCase();
  if (host === 'localhost' || host.endsWith('.localhost')) return false;
  if (isIP(host) !== 0) return isPublicAddress(host);
  try {
    return (await resolve(host)).every(isPublicAddress);
  } catch {
    return true;
  }
}

/**
 * "Try the demo API" (S16): a project whose environment points at the demo
 * upstream this server hosts, with the bundled spec imported. Calling it again
 * reuses the live demo project; one left without tools (a failed first try)
 * is imported again.
 */
@Injectable()
export class DemoProjectService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly projects: ProjectsService,
    private readonly imports: ImportsService,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  async create(context: WorkspaceContext): Promise<DemoProject> {
    if (!contextCan(context, 'import:run')) {
      throw new AppException('FORBIDDEN', {
        message: permissionDeniedReason('import:run'),
      });
    }
    const publicUrl = resolvePublicApiUrl({
      PUBLIC_API_URL: this.config.get('PUBLIC_API_URL', { infer: true }),
      PORT: this.config.get('PORT', { infer: true }),
    });
    const baseUrl = `${publicUrl}${DEMO_UPSTREAM_PATH}`;
    if (
      !(await demoReachable(
        baseUrl,
        this.config.get('OUTBOUND_ALLOW_PRIVATE', { infer: true }),
      ))
    ) {
      throw new AppException('DEMO_UNAVAILABLE', {
        message:
          'This server’s public URL is a private address, so tools can’t call the demo API',
        hint: 'For local development set OUTBOUND_ALLOW_PRIVATE=true in apps/api/.env and restart the API.',
      });
    }

    const existing = await this.prisma.project.findFirst({
      where: {
        workspaceId: context.workspaceId,
        deletedAt: null,
        environments: { some: { baseUrl } },
      },
      orderBy: { createdAt: 'desc' },
      select: { id: true, slug: true, name: true },
    });
    if (existing) {
      const [tool, importing] = await Promise.all([
        this.prisma.tool.findFirst({
          where: { workspaceId: context.workspaceId, projectId: existing.id },
          select: { id: true },
        }),
        this.prisma.operation.findFirst({
          where: {
            workspaceId: context.workspaceId,
            projectId: existing.id,
            type: 'OPENAPI_IMPORT',
            status: { in: ['QUEUED', 'RUNNING'] },
          },
          select: { id: true },
        }),
      ]);
      const project = { slug: existing.slug, name: existing.name };
      if (tool || importing) return { project, operationId: null, created: false };
      return {
        project,
        operationId: await this.importSpec(context, existing.slug, publicUrl),
        created: false,
      };
    }

    const created = await this.projects.create(context, {
      name: DEMO_PROJECT_NAME,
      description: 'A sample bookshop API hosted by SpecAgentify. Its data is public.',
      environment: { name: 'demo', baseUrl, extraAllowedHosts: [] },
    });
    return {
      project: { slug: created.slug, name: created.name },
      operationId: await this.importSpec(context, created.slug, publicUrl),
      created: true,
    };
  }

  private async importSpec(
    context: WorkspaceContext,
    slug: string,
    publicUrl: string,
  ): Promise<string> {
    const preview = await this.imports.preview(context, slug, {
      kind: 'paste',
      text: JSON.stringify(demoSpec(publicUrl)),
    });
    const operation = await this.imports.commit(context, slug, preview.previewId, {});
    return operation.id;
  }
}
