import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { can } from '@specagentify/shared';
import { createHash } from 'node:crypto';
import type { ApiKeyPrincipal } from '../auth/principal';
import type { AppEnv } from '../config/env';
import { PrismaService } from '../prisma/prisma.service';
import { type KeyMode, hashesEqual, hashSecret, parseKey } from './key-format';

/** Why a key was refused; logged, never sent (callers get one generic 401). */
export type ApiKeyFailure =
  | 'MISSING'
  | 'MALFORMED'
  | 'WRONG_MODE'
  | 'UNKNOWN'
  | 'PEPPER_VERSION'
  | 'WRONG_SECRET'
  | 'REVOKED'
  | 'EXPIRED'
  | 'CREATOR_LOST_ACCESS'
  | 'NO_LIVE_PROJECTS';

export class ApiKeyRejected extends Error {
  constructor(readonly reason: ApiKeyFailure) {
    super(`API key rejected: ${reason}`);
    this.name = 'ApiKeyRejected';
  }
}

const LAST_USED_THROTTLE_MS = 60_000;

/**
 * Turns `Authorization: Bearer sa_…` into an `ApiKeyPrincipal`. Looks keys up
 * by public id (deliberately not tenant-scoped: the workspace isn't known
 * yet), compares the HMAC in constant time, and checks revocation, expiry and
 * that the creator still may hold keys. No caching: revocation is immediate.
 */
@Injectable()
export class ApiKeyAuthService {
  private readonly logger = new Logger(ApiKeyAuthService.name);
  private readonly pepper: Buffer;
  readonly pepperVersion: number;
  readonly mode: KeyMode;
  private readonly pending = new Set<Promise<unknown>>();

  constructor(
    private readonly prisma: PrismaService,
    config: ConfigService<AppEnv, true>,
  ) {
    const configured = config.get('API_KEY_PEPPER', { infer: true });
    // Outside production a fixed pepper keeps dev keys stable across restarts.
    this.pepper = configured
      ? Buffer.from(configured, 'base64')
      : createHash('sha256').update('specagentify-dev-api-key-pepper').digest();
    this.pepperVersion = config.get('API_KEY_PEPPER_VERSION', { infer: true });
    this.mode =
      config.get('NODE_ENV', { infer: true }) === 'production' ? 'live' : 'test';
  }

  hash(secret: string): string {
    return hashSecret(this.pepper, secret);
  }

  async authenticate(
    authorization: string | undefined,
    ip: string | null,
  ): Promise<ApiKeyPrincipal> {
    const raw = /^Bearer\s+(\S+)$/i.exec(authorization ?? '')?.[1];
    if (!raw) throw new ApiKeyRejected('MISSING');
    const parsed = parseKey(raw);
    if (!parsed) throw new ApiKeyRejected('MALFORMED');
    if (parsed.mode !== this.mode) throw new ApiKeyRejected('WRONG_MODE');

    const key = await this.prisma.apiKey.findUnique({
      where: { publicId: parsed.publicId },
      include: {
        projects: {
          include: {
            project: { select: { deletedAt: true } },
            toolsets: { select: { toolsetId: true } },
          },
        },
        workspace: { select: { deletedAt: true } },
      },
    });
    if (!key) throw new ApiKeyRejected('UNKNOWN');
    if (key.pepperVersion !== this.pepperVersion) {
      this.logger.error(
        `API key ${key.publicId} uses unknown pepper version ${key.pepperVersion}`,
      );
      throw new ApiKeyRejected('PEPPER_VERSION');
    }
    if (!hashesEqual(key.secretHash, this.hash(parsed.secret)))
      throw new ApiKeyRejected('WRONG_SECRET');
    if (key.revokedAt) throw new ApiKeyRejected('REVOKED');
    if (key.expiresAt && key.expiresAt.getTime() <= Date.now())
      throw new ApiKeyRejected('EXPIRED');
    if (key.workspace.deletedAt) throw new ApiKeyRejected('NO_LIVE_PROJECTS');

    const membership = await this.prisma.workspaceMember.findUnique({
      where: {
        workspaceId_userId: { workspaceId: key.workspaceId, userId: key.createdById },
      },
      select: { role: true },
    });
    if (!membership || !can(membership.role, 'apikeys:manage:own')) {
      throw new ApiKeyRejected('CREATOR_LOST_ACCESS');
    }
    const projects = key.projects
      .filter((p) => p.project.deletedAt === null)
      .map((p) => ({
        projectId: p.projectId,
        environmentId: p.environmentId,
        // Fail closed: a scoped project with no toolsets left reaches nothing.
        toolsetIds: p.toolsetScoped ? p.toolsets.map((t) => t.toolsetId) : null,
      }));
    if (projects.length === 0) throw new ApiKeyRejected('NO_LIVE_PROJECTS');

    this.touch(key.id, key.workspaceId, ip);
    return {
      kind: 'apiKey',
      keyId: key.id,
      publicId: key.publicId,
      name: key.name,
      workspaceId: key.workspaceId,
      createdById: key.createdById,
      projects,
      capabilities: key.capabilities,
      expiresAt: key.expiresAt,
    };
  }

  /** Waits for pending last-used writes (tests). */
  async flushPending(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /** At most one write per key per minute; failures are logged, never thrown. */
  private touch(keyId: string, workspaceId: string, ip: string | null): void {
    const threshold = new Date(Date.now() - LAST_USED_THROTTLE_MS);
    const write = this.prisma.apiKey
      .updateMany({
        where: {
          id: keyId,
          workspaceId,
          OR: [{ lastUsedAt: null }, { lastUsedAt: { lt: threshold } }],
        },
        data: { lastUsedAt: new Date(), lastUsedIp: ip },
      })
      .catch((error: unknown) => {
        this.logger.warn(`Could not record API key use: ${(error as Error).message}`);
      });
    this.pending.add(write);
    void write.finally(() => this.pending.delete(write));
  }
}
