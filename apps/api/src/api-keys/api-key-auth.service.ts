import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { WorkspaceRole } from '@specagentify/database';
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

/** One key with everything `authenticate` checks, from a single query. */
interface KeyRow {
  id: string;
  workspaceId: string;
  createdById: string;
  name: string;
  publicId: string;
  secretHash: string;
  pepperVersion: number;
  capabilities: string[];
  expiresAt: Date | null;
  revokedAt: Date | null;
  lastUsedAt: Date | null;
  workspaceDeleted: boolean;
  /** The creator's role in the key's workspace; null when no longer a member. */
  creatorRole: WorkspaceRole | null;
  projects: Array<{
    projectId: string;
    environmentId: string | null;
    toolsetScoped: boolean;
    /** The project is not in the trash. */
    live: boolean;
    toolsetIds: string[];
  }>;
}

/**
 * Turns `Authorization: Bearer sa_…` into an `ApiKeyPrincipal`. Looks keys up
 * by public id (deliberately not tenant-scoped: the workspace isn't known
 * yet), compares the HMAC in constant time, and checks revocation, expiry and
 * that the creator still may hold keys. No caching: revocation is immediate.
 *
 * Every agent request runs this, so the key, its projects and toolsets, its
 * workspace and its creator's membership come from one query (Prisma's
 * `include` would make six round trips).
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

    const key = await this.findKey(parsed.publicId);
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
    if (key.workspaceDeleted) throw new ApiKeyRejected('NO_LIVE_PROJECTS');

    if (!key.creatorRole || !can(key.creatorRole, 'apikeys:manage:own')) {
      throw new ApiKeyRejected('CREATOR_LOST_ACCESS');
    }
    const projects = key.projects
      .filter((p) => p.live)
      .map((p) => ({
        projectId: p.projectId,
        environmentId: p.environmentId,
        // Fail closed: a scoped project with no toolsets left reaches nothing.
        toolsetIds: p.toolsetScoped ? p.toolsetIds : null,
      }));
    if (projects.length === 0) throw new ApiKeyRejected('NO_LIVE_PROJECTS');

    this.touch(key, ip);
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

  private async findKey(publicId: string): Promise<KeyRow | undefined> {
    const rows = await this.prisma.$queryRaw<KeyRow[]>`
      SELECT k."id", k."workspaceId", k."createdById", k."name", k."publicId",
             k."secretHash", k."pepperVersion", k."capabilities",
             k."expiresAt", k."revokedAt", k."lastUsedAt",
             (w."deletedAt" IS NOT NULL) AS "workspaceDeleted",
             m."role"::text AS "creatorRole",
             COALESCE((
               SELECT json_agg(json_build_object(
                        'projectId', kp."projectId",
                        'environmentId', kp."environmentId",
                        'toolsetScoped', kp."toolsetScoped",
                        'live', p."deletedAt" IS NULL,
                        'toolsetIds', COALESCE((
                          SELECT json_agg(t."toolsetId" ORDER BY t."toolsetId")
                          FROM "ApiKeyToolset" t
                          WHERE t."apiKeyId" = kp."apiKeyId"
                            AND t."projectId" = kp."projectId"
                        ), '[]'::json)
                      ) ORDER BY kp."projectId")
               FROM "ApiKeyProject" kp
               JOIN "Project" p
                 ON p."id" = kp."projectId" AND p."workspaceId" = kp."workspaceId"
               WHERE kp."apiKeyId" = k."id"
             ), '[]'::json) AS "projects"
      FROM "ApiKey" k
      JOIN "Workspace" w ON w."id" = k."workspaceId"
      LEFT JOIN "WorkspaceMember" m
        ON m."workspaceId" = k."workspaceId" AND m."userId" = k."createdById"
      WHERE k."publicId" = ${publicId}`;
    return rows[0];
  }

  /** Waits for pending last-used writes (tests). */
  async flushPending(): Promise<void> {
    await Promise.allSettled([...this.pending]);
  }

  /**
   * At most one write per key per minute; failures are logged, never thrown.
   * Skipped without a query when the row just read was used within the
   * minute; the conditional `where` still settles concurrent requests.
   */
  private touch(
    key: Pick<KeyRow, 'id' | 'workspaceId' | 'lastUsedAt'>,
    ip: string | null,
  ): void {
    const threshold = new Date(Date.now() - LAST_USED_THROTTLE_MS);
    if (key.lastUsedAt && key.lastUsedAt >= threshold) return;
    const write = this.prisma.apiKey
      .updateMany({
        where: {
          id: key.id,
          workspaceId: key.workspaceId,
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
