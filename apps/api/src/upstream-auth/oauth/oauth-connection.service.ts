import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import {
  type AuthProfile,
  type AuthUser,
  type OAuthAuthorizeResponse,
  type OAuthCompleteInput,
  type OAuthCompleteResult,
  type OAuthConfig,
  OAUTH_STATE_TTL_MINUTES,
  oauthConfigSchema,
} from '@specagentify/shared';
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import type { UserPrincipal } from '../../auth/principal';
import { AuditService } from '../../audit/audit.service';
import { assertWorkspaceAccess } from '../../authz/workspace-access';
import type { WorkspaceContext } from '../../authz/workspace-context';
import { SecretBoxService, secretAad } from '../../common/crypto/secret-box.service';
import { AppException } from '../../common/errors/app-exception';
import type { AppEnv } from '../../config/env';
import { publicWebUrl } from '../../members/web-url';
import { PrismaService } from '../../prisma/prisma.service';
import { ProjectAccessService } from '../../projects/project-access.service';
import { WorkspaceResolver } from '../../workspaces/workspace-resolver.service';
import { profileInclude, toAuthProfile } from '../upstream-auth.service';
import {
  authorizationUrl,
  clean,
  configBinding,
  hashState,
  newState,
  pkcePair,
  providerError,
} from './oauth-protocol';
import { OAuthTokenService, refreshAad, wipedState } from './oauth-token.service';

const verifierAad = (requestId: string): string =>
  secretAad('OAuthAuthorizationRequest', requestId, 'verifier');

const MAX_OPEN_REQUESTS = 5;

function stateInvalid(): AppException {
  return new AppException('OAUTH_STATE_INVALID');
}

/** Connect, complete, test and disconnect OAuth2 credentials (S08). */
@Injectable()
export class OAuthConnectionService {
  constructor(
    private readonly prisma: PrismaService,
    private readonly access: ProjectAccessService,
    private readonly secretBox: SecretBoxService,
    private readonly tokens: OAuthTokenService,
    private readonly audit: AuditService,
    private readonly resolver: WorkspaceResolver,
    private readonly config: ConfigService<AppEnv, true>,
  ) {}

  /** Where providers send people back; registered at the provider exactly. */
  redirectUri(): string {
    return `${publicWebUrl(this.config).replace(/\/+$/, '')}/oauth/callback`;
  }

  async authorize(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
  ): Promise<OAuthAuthorizeResponse> {
    const { row, config } = await this.oauthProfile(context, slug, profileId);
    if (config.grant !== 'authorization_code') {
      throw new AppException('CONFLICT', {
        message: 'Client-credentials credentials connect on their own; use Test',
      });
    }
    if (!row.isActive) {
      throw new AppException('CONFLICT', { message: 'Activate the credential first' });
    }
    // The verifier and tokens are sealed: refuse before sending anyone away.
    if (!this.secretBox.isConfigured)
      throw new AppException('ENCRYPTION_NOT_CONFIGURED');
    const { verifier, challenge } = pkcePair();
    const state = newState();
    const id = randomUUID();
    const expiresAt = new Date(Date.now() + OAUTH_STATE_TTL_MINUTES * 60_000);
    const userId = context.principal.userId;
    await this.prisma.$transaction(async (tx) => {
      // One open sign-in per person and profile; at most a few per profile.
      await tx.oAuthAuthorizationRequest.deleteMany({
        where: {
          workspaceId: context.workspaceId,
          profileId: row.id,
          userId,
          consumedAt: null,
        },
      });
      const open = await tx.oAuthAuthorizationRequest.findMany({
        where: {
          workspaceId: context.workspaceId,
          profileId: row.id,
          consumedAt: null,
        },
        orderBy: { createdAt: 'desc' },
        skip: MAX_OPEN_REQUESTS - 1,
        select: { id: true },
      });
      if (open.length > 0) {
        await tx.oAuthAuthorizationRequest.deleteMany({
          where: {
            workspaceId: context.workspaceId,
            id: { in: open.map((r) => r.id) },
          },
        });
      }
      await tx.oAuthAuthorizationRequest.create({
        data: {
          id,
          stateHash: hashState(state),
          workspaceId: context.workspaceId,
          profileId: row.id,
          userId,
          codeVerifierSealed: this.secretBox.seal(verifier, verifierAad(id)),
          configBinding: configBinding(config),
          expiresAt,
        },
      });
    });
    const redirectUri = this.redirectUri();
    return {
      authorizationUrl: authorizationUrl(config, { state, challenge, redirectUri }),
      redirectUri,
      expiresAt: expiresAt.toISOString(),
    };
  }

  /**
   * Finishes a sign-in posted by the web callback page. Every refusal before
   * the request is consumed looks the same, and consumes nothing, so a state
   * posted by someone else can't burn the owner's sign-in.
   */
  async complete(
    principal: UserPrincipal,
    user: AuthUser,
    input: OAuthCompleteInput,
  ): Promise<OAuthCompleteResult> {
    const [found] = await this.prisma.$queryRaw<{ id: string; workspaceId: string }[]>`
      SELECT "id", "workspaceId" FROM "OAuthAuthorizationRequest"
      WHERE "stateHash" = ${hashState(input.state)}`;
    if (!found) throw stateInvalid();
    const request = await this.prisma.oAuthAuthorizationRequest.findFirst({
      where: { id: found.id, workspaceId: found.workspaceId },
      include: { profile: { include: { project: true } } },
    });
    if (
      !request ||
      request.userId !== principal.userId ||
      request.consumedAt !== null ||
      request.expiresAt.getTime() <= Date.now()
    ) {
      throw stateInvalid();
    }

    // Same rules as AuthzGuard for a `credentials:write` route.
    let workspace: WorkspaceContext;
    try {
      workspace = await this.resolver.resolve(principal, user, request.workspaceId);
    } catch {
      throw stateInvalid();
    }
    try {
      assertWorkspaceAccess(workspace, principal, 'credentials:write');
    } catch (error) {
      if (error instanceof AppException && error.code === 'MFA_REQUIRED') throw error;
      throw stateInvalid();
    }

    const { profile } = request;
    const parsed = oauthConfigSchema.safeParse(profile.config);
    if (
      profile.type !== 'OAUTH2' ||
      !profile.isActive ||
      profile.project.deletedAt !== null ||
      !parsed.success ||
      parsed.data.grant !== 'authorization_code' ||
      configBinding(parsed.data) !== request.configBinding
    ) {
      throw stateInvalid();
    }
    const config = parsed.data;

    const { count } = await this.prisma.oAuthAuthorizationRequest.updateMany({
      where: {
        id: request.id,
        workspaceId: request.workspaceId,
        consumedAt: null,
        expiresAt: { gt: new Date() },
      },
      data: { consumedAt: new Date() },
    });
    if (count === 0) throw stateInvalid();

    const target = { workspaceId: request.workspaceId, profileId: profile.id };
    const before = await this.prisma.upstreamOAuthState.findFirst({ where: target });
    const wasConnected = before?.status === 'CONNECTED';
    const result = (status: OAuthCompleteResult['status'], error: string | null) => ({
      workspaceId: request.workspaceId,
      projectSlug: profile.project.slug,
      profileId: profile.id,
      status,
      error,
    });

    if ('error' in input) {
      const message = providerError(
        clean(input.error, 64),
        input.errorDescription ? clean(input.errorDescription, 200) : null,
      );
      await this.failSignIn(
        principal,
        profile,
        config,
        wasConnected,
        message,
        input.error,
      );
      return result(wasConnected ? 'CONNECTED' : 'ERROR', message);
    }

    const verifier = this.secretBox.open(
      request.codeVerifierSealed,
      verifierAad(request.id),
    );
    const outcome = await this.tokens.requestToken(profile, config, {
      type: 'authorization_code',
      code: input.code,
      verifier,
      redirectUri: this.redirectUri(),
    });
    if (!outcome.ok) {
      const { failure } = outcome;
      await this.failSignIn(
        principal,
        profile,
        config,
        wasConnected || failure.kind === 'transient',
        failure.message,
        failure.error,
      );
      return result(
        wasConnected ? 'CONNECTED' : (before?.status ?? 'DISCONNECTED'),
        failure.message,
      );
    }

    const now = new Date();
    await this.prisma.$transaction(async (tx) => {
      await tx.upstreamOAuthState.updateMany({
        where: target,
        data: {
          ...this.tokens.tokenData(profile.id, outcome.tokens, null),
          // A new connection never keeps an old refresh token.
          refreshTokenSealed: outcome.tokens.refreshToken
            ? this.secretBox.seal(outcome.tokens.refreshToken, refreshAad(profile.id))
            : null,
          connectedById: principal.userId,
          connectedAt: now,
          leaseId: null,
          leaseUntil: null,
        },
      });
      await this.audit.record(
        {
          action: 'credential.oauth_connected',
          workspaceId: request.workspaceId,
          principal,
          target: { type: 'upstream_auth_profile', id: profile.id },
          metadata: {
            name: profile.name,
            grant: config.grant,
            ...(outcome.tokens.scope ? { scopeGranted: outcome.tokens.scope } : {}),
          },
        },
        tx,
      );
    });
    return result('CONNECTED', null);
  }

  /** Fetch or refresh now, ignoring the cache and backoff. */
  async test(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
  ): Promise<AuthProfile> {
    const { row } = await this.oauthProfile(context, slug, profileId);
    if (!row.isActive) {
      throw new AppException('CONFLICT', { message: 'Activate the credential first' });
    }
    await this.tokens.getAccessToken(row, {
      force: true,
      principal: context.principal,
    });
    return this.view(context, row.projectId, row.id);
  }

  async disconnect(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
  ): Promise<AuthProfile> {
    const { row, config } = await this.oauthProfile(context, slug, profileId);
    await this.prisma.$transaction(async (tx) => {
      await tx.upstreamOAuthState.updateMany({
        where: { workspaceId: context.workspaceId, profileId: row.id },
        data: wipedState('DISCONNECTED'),
      });
      await tx.oAuthAuthorizationRequest.deleteMany({
        where: { workspaceId: context.workspaceId, profileId: row.id },
      });
      await this.audit.record(
        {
          action: 'credential.oauth_disconnected',
          workspaceId: context.workspaceId,
          target: { type: 'upstream_auth_profile', id: row.id },
          metadata: { name: row.name, grant: config.grant },
        },
        tx,
      );
    });
    return this.view(context, row.projectId, row.id);
  }

  // --- helpers ---------------------------------------------------------------

  private async oauthProfile(
    context: WorkspaceContext,
    slug: string,
    profileId: string,
  ) {
    const project = await this.access.requireProject(
      context,
      slug,
      'credentials:write',
    );
    if (!z.uuid().safeParse(profileId).success) {
      throw new AppException('NOT_FOUND', { message: 'Credential not found' });
    }
    const row = await this.prisma.upstreamAuthProfile.findFirst({
      where: { id: profileId, workspaceId: context.workspaceId, projectId: project.id },
    });
    if (!row) throw new AppException('NOT_FOUND', { message: 'Credential not found' });
    const parsed =
      row.type === 'OAUTH2' ? oauthConfigSchema.safeParse(row.config) : null;
    if (!parsed?.success) {
      throw new AppException('CONFLICT', { message: 'Not an OAuth credential' });
    }
    return { row, config: parsed.data };
  }

  private async view(
    context: WorkspaceContext,
    projectId: string,
    profileId: string,
  ): Promise<AuthProfile> {
    const row = await this.prisma.upstreamAuthProfile.findFirst({
      where: { id: profileId, workspaceId: context.workspaceId, projectId },
      include: profileInclude(),
    });
    if (!row) throw new AppException('NOT_FOUND', { message: 'Credential not found' });
    return toAuthProfile(row);
  }

  /**
   * A sign-in that didn't connect. A working connection is left alone (the
   * person cancelled a re-authorisation); otherwise the profile shows ERROR.
   */
  private async failSignIn(
    principal: UserPrincipal,
    profile: { id: string; workspaceId: string; name: string },
    config: OAuthConfig,
    keepState: boolean,
    message: string,
    error: string | null,
  ): Promise<void> {
    await this.prisma.$transaction(async (tx) => {
      if (!keepState) {
        await tx.upstreamOAuthState.updateMany({
          where: { workspaceId: profile.workspaceId, profileId: profile.id },
          data: wipedState('ERROR', message),
        });
      }
      await this.audit.record(
        {
          action: 'credential.oauth_refresh_failed',
          workspaceId: profile.workspaceId,
          principal,
          target: { type: 'upstream_auth_profile', id: profile.id },
          metadata: {
            name: profile.name,
            grant: config.grant,
            phase: 'authorize',
            ...(error && /^[A-Za-z0-9_.-]{1,64}$/.test(error) ? { error } : {}),
          },
        },
        tx,
      );
    });
  }
}
