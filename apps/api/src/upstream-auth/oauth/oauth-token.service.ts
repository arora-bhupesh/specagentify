import { Injectable, Logger } from '@nestjs/common';
import type { Prisma, UpstreamOAuthState } from '@specagentify/database';
import { type OAuthConfig, oauthConfigSchema } from '@specagentify/shared';
import { randomUUID } from 'node:crypto';
import { type Principal, systemPrincipal } from '../../auth/principal';
import { AuditService } from '../../audit/audit.service';
import {
  SecretBoxError,
  SecretBoxService,
  secretAad,
} from '../../common/crypto/secret-box.service';
import { AppException } from '../../common/errors/app-exception';
import { OutboundRequestError } from '../../common/net/outbound-error';
import { SafeHttpClient } from '../../common/net/safe-http-client';
import { NotificationsService } from '../../notifications/notifications.service';
import { PrismaService } from '../../prisma/prisma.service';
import {
  parseTokenResponse,
  type TokenFailure,
  type TokenGrant,
  type TokenOutcome,
  type TokenSet,
  tokenRequest,
} from './oauth-protocol';

export const accessAad = (profileId: string): string =>
  secretAad('UpstreamOAuthState', profileId, 'access');
export const refreshAad = (profileId: string): string =>
  secretAad('UpstreamOAuthState', profileId, 'refresh');
const clientSecretAad = (profileId: string): string =>
  secretAad('UpstreamAuthProfile', profileId, 'secret');

export const TOKEN_TIMEOUT_MS = 10_000;
const LEASE_SECONDS = 20;
const WAIT_STEP_MS = 250;
const WAIT_MAX_MS = 12_000;
const MAX_SKEW_MS = 60_000;
const BACKOFF_BASE_MS = 30_000;
const BACKOFF_MAX_MS = 10 * 60_000;

/** The profile fields the token service needs. */
export type OAuthProfile = {
  id: string;
  workspaceId: string;
  name: string;
  config: unknown;
  secretSealed: string | null;
};

export type TokenOptions = {
  /** Refresh unless the token stays valid this long (proactive job). */
  minValidityMs?: number;
  /** Fetch / refresh now, ignoring the cache, backoff and sticky ERROR (Test). */
  force?: boolean;
  /** Who audit rows name. Default: the system (an automatic refresh). */
  principal?: Principal | null;
};

/** Clears every token and the lease; an in-flight refresh then can't write. */
export function wipedState(
  status: 'DISCONNECTED' | 'ERROR',
  lastError: string | null = null,
): Prisma.UpstreamOAuthStateUpdateManyMutationInput {
  return {
    status,
    lastError,
    accessTokenSealed: null,
    refreshTokenSealed: null,
    tokenType: null,
    expiresAt: null,
    scopeGranted: null,
    failures: 0,
    retryAfter: null,
    leaseId: null,
    leaseUntil: null,
  };
}

export function notConnected(name: string): AppException {
  return new AppException('UPSTREAM_AUTH_NOT_CONNECTED', {
    message: `The OAuth credential ${JSON.stringify(name)} isn’t connected`,
    details: { credential: name },
  });
}

export function unavailable(name: string, retryAfterMs?: number): AppException {
  return new AppException('UPSTREAM_AUTH_UNAVAILABLE', {
    message: `The token endpoint for the OAuth credential ${JSON.stringify(name)} is unavailable`,
    details: {
      credential: name,
      ...(retryAfterMs !== undefined
        ? { retryAfterMs: Math.max(0, retryAfterMs) }
        : {}),
    },
  });
}

/** What a failed outbound request means for the connection. */
function outboundFailure(error: OutboundRequestError): TokenFailure {
  switch (error.reason) {
    case 'TIMEOUT':
      return {
        kind: 'transient',
        message: 'The token endpoint timed out',
        error: null,
      };
    case 'NETWORK_ERROR':
      return {
        kind: 'transient',
        message: 'The token endpoint couldn’t be reached',
        error: null,
      };
    case 'RESPONSE_TOO_LARGE':
      return {
        kind: 'transient',
        message: 'The token endpoint’s answer was too large',
        error: null,
      };
    case 'TOO_MANY_REDIRECTS':
      return {
        kind: 'definitive',
        message: 'The token endpoint redirected; use its final URL',
        error: null,
      };
    default:
      return {
        kind: 'definitive',
        message: 'The token URL isn’t reachable from SpecAgentify',
        error: null,
      };
  }
}

/**
 * OAuth2 access tokens for upstream calls (S08). Fresh cached tokens are used
 * as they are; otherwise exactly one caller per profile (in process: a shared
 * promise; across instances: a lease on the state row) talks to the token
 * endpoint, outside any transaction, and writes the result only while it
 * still holds the lease.
 */
@Injectable()
export class OAuthTokenService {
  private readonly logger = new Logger(OAuthTokenService.name);
  private readonly inflight = new Map<string, Promise<string>>();

  constructor(
    private readonly prisma: PrismaService,
    private readonly secretBox: SecretBoxService,
    private readonly http: SafeHttpClient,
    private readonly audit: AuditService,
    private readonly notifications: NotificationsService,
  ) {}

  /** A usable access token for `profile`, or an AppException. */
  getAccessToken(profile: OAuthProfile, options: TokenOptions = {}): Promise<string> {
    const running = this.inflight.get(profile.id);
    if (running) return running;
    const promise = this.obtain(profile, options, true).finally(() => {
      this.inflight.delete(profile.id);
    });
    this.inflight.set(profile.id, promise);
    return promise;
  }

  // --- internals -------------------------------------------------------------

  private async obtain(
    profile: OAuthProfile,
    options: TokenOptions,
    mayWait: boolean,
  ): Promise<string> {
    const parsed = oauthConfigSchema.safeParse(profile.config);
    if (!parsed.success) throw notConnected(profile.name);
    const config = parsed.data;
    const state = await this.read(profile);
    if (!state) throw notConnected(profile.name);

    if (!options.force) {
      const cached = this.freshToken(state, options.minValidityMs ?? 0);
      if (cached) return cached;
      if (state.retryAfter && state.retryAfter.getTime() > Date.now()) {
        throw unavailable(profile.name, state.retryAfter.getTime() - Date.now());
      }
      // A refused client stays refused until edited or tested (no request per call).
      if (state.status === 'ERROR' && config.grant === 'client_credentials') {
        throw notConnected(profile.name);
      }
    }
    if (config.grant === 'authorization_code' && !state.refreshTokenSealed) {
      // Nothing to refresh with; a not-yet-expired token is still usable.
      const current = this.unexpiredToken(state);
      if (current) return current;
      throw notConnected(profile.name);
    }

    const leaseId = randomUUID();
    const won = await this.prisma.$executeRaw`
      UPDATE "UpstreamOAuthState"
      SET "leaseId" = ${leaseId}::uuid,
          "leaseUntil" = timezone('UTC', now()) + make_interval(secs => ${LEASE_SECONDS})
      WHERE "profileId" = ${profile.id}::uuid
        AND "workspaceId" = ${profile.workspaceId}::uuid
        AND ("leaseUntil" IS NULL OR "leaseUntil" < timezone('UTC', now()))`;
    if (won === 0) {
      if (!mayWait) throw unavailable(profile.name);
      return this.awaitHolder(profile, options, state);
    }

    try {
      const current = await this.read(profile);
      if (!current) throw notConnected(profile.name);
      if (!options.force) {
        const cached = this.freshToken(current, options.minValidityMs ?? 0);
        if (cached) return cached;
      }
      const grant = this.grantFor(config, current);
      if (!grant) throw notConnected(profile.name);
      const outcome = await this.requestToken(profile, config, grant);
      return await this.commit(
        profile,
        config,
        current,
        leaseId,
        grant.type,
        outcome,
        options,
      );
    } finally {
      // Normally cleared by commit; this covers thrown paths. Never steals.
      await this.prisma.upstreamOAuthState
        .updateMany({
          where: { profileId: profile.id, workspaceId: profile.workspaceId, leaseId },
          data: { leaseId: null, leaseUntil: null },
        })
        .catch((error: unknown) => {
          this.logger.warn(
            { err: error, profileId: profile.id },
            'Lease release failed',
          );
        });
    }
  }

  /** Another instance holds the lease: use a still-valid token or wait. */
  private async awaitHolder(
    profile: OAuthProfile,
    options: TokenOptions,
    state: UpstreamOAuthState,
  ): Promise<string> {
    const current = this.unexpiredToken(state);
    if (current && !options.force) return current;
    const deadline = Date.now() + WAIT_MAX_MS;
    while (Date.now() < deadline) {
      await new Promise((resolve) => setTimeout(resolve, WAIT_STEP_MS));
      const next = await this.read(profile);
      if (!next) throw notConnected(profile.name);
      if (!next.leaseUntil || next.leaseUntil.getTime() < Date.now()) {
        return this.obtain(profile, { ...options, force: false }, false);
      }
    }
    throw unavailable(profile.name);
  }

  private grantFor(config: OAuthConfig, state: UpstreamOAuthState): TokenGrant | null {
    if (config.grant === 'client_credentials') return { type: 'client_credentials' };
    if (!state.refreshTokenSealed) return null;
    return {
      type: 'refresh_token',
      refreshToken: this.open(state.refreshTokenSealed, refreshAad(state.profileId)),
    };
  }

  /** One token request; never throws for provider or network failures. */
  async requestToken(
    profile: OAuthProfile,
    config: OAuthConfig,
    grant: TokenGrant,
  ): Promise<TokenOutcome> {
    const secret = profile.secretSealed
      ? this.open(profile.secretSealed, clientSecretAad(profile.id))
      : null;
    const { headers, body } = tokenRequest(config, secret, grant);
    const scrub = [
      secret,
      grant.type === 'refresh_token' ? grant.refreshToken : null,
      grant.type === 'authorization_code' ? grant.code : null,
    ].filter((value): value is string => Boolean(value));
    try {
      const response = await this.http.request({
        url: config.tokenUrl,
        method: 'POST',
        headers,
        body,
        // No projectId: only the built-in network rules apply, and with no
        // redirects the token host is the only host reached (deviation 2).
        egress: { purpose: 'oauth.token', workspaceId: profile.workspaceId },
        timeoutMs: TOKEN_TIMEOUT_MS,
        maxResponseBytes: 64 * 1024,
        maxRedirects: 0,
      });
      return parseTokenResponse(response.status, response.body, grant.type, scrub);
    } catch (error) {
      if (error instanceof OutboundRequestError) {
        return { ok: false, failure: outboundFailure(error) };
      }
      throw error;
    }
  }

  /**
   * Writes the outcome while still holding the lease, commits, then returns
   * the token or throws. A wipe meanwhile (0 rows) discards the result.
   */
  private async commit(
    profile: OAuthProfile,
    config: OAuthConfig,
    state: UpstreamOAuthState,
    leaseId: string,
    grant: TokenGrant['type'],
    outcome: TokenOutcome,
    options: TokenOptions,
  ): Promise<string> {
    const where = { profileId: profile.id, workspaceId: profile.workspaceId, leaseId };
    const principal = options.principal ?? systemPrincipal('oauth-refresh');
    if (outcome.ok) {
      const written = await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.upstreamOAuthState.updateMany({
          where,
          data: {
            ...this.tokenData(profile.id, outcome.tokens, state),
            leaseId: null,
            leaseUntil: null,
          },
        });
        if (count === 1 && state.status !== 'CONNECTED') {
          await this.audit.record(
            {
              action: 'credential.oauth_connected',
              workspaceId: profile.workspaceId,
              principal,
              target: { type: 'upstream_auth_profile', id: profile.id },
              metadata: { name: profile.name, grant: config.grant },
            },
            tx,
          );
        }
        return count;
      });
      if (written === 0) throw notConnected(profile.name);
      return outcome.tokens.accessToken;
    }

    const { failure } = outcome;
    if (failure.kind === 'definitive') {
      await this.prisma.$transaction(async (tx) => {
        const { count } = await tx.upstreamOAuthState.updateMany({
          where,
          data: wipedState('ERROR', failure.message),
        });
        if (count === 1) {
          await this.audit.record(
            {
              action: 'credential.oauth_refresh_failed',
              workspaceId: profile.workspaceId,
              principal,
              target: { type: 'upstream_auth_profile', id: profile.id },
              metadata: {
                name: profile.name,
                grant: config.grant,
                phase: grant === 'refresh_token' ? 'refresh' : 'fetch',
                ...(failure.error ? { error: failure.error } : {}),
              },
            },
            tx,
          );
          // Alert the admins once, when a working connection breaks; a
          // failing forced Test on an already broken one tells nobody again.
          if (state.status !== 'ERROR') await this.notifyBroken(tx, profile);
        }
      });
      throw notConnected(profile.name);
    }

    const failures = state.failures + 1;
    const backoff = Math.min(BACKOFF_BASE_MS * 2 ** (failures - 1), BACKOFF_MAX_MS);
    const retryAfterMs = Math.round(backoff * (0.8 + Math.random() * 0.4));
    await this.prisma.upstreamOAuthState.updateMany({
      where,
      data: {
        failures,
        retryAfter: new Date(Date.now() + retryAfterMs),
        lastError: failure.message,
        leaseId: null,
        leaseUntil: null,
      },
    });
    throw unavailable(profile.name, retryAfterMs);
  }

  private async notifyBroken(
    tx: Prisma.TransactionClient,
    profile: OAuthProfile,
  ): Promise<void> {
    const row = await tx.upstreamAuthProfile.findFirst({
      where: { id: profile.id, workspaceId: profile.workspaceId },
      select: { project: { select: { slug: true } } },
    });
    if (!row) return;
    await this.notifications.emit(tx, {
      type: 'oauth.connection_error',
      workspaceId: profile.workspaceId,
      profileId: profile.id,
      profileName: profile.name,
      projectSlug: row.project.slug,
    });
  }

  /** The update for a successful token answer (rotation honoured). */
  tokenData(
    profileId: string,
    tokens: TokenSet,
    previous: Pick<UpstreamOAuthState, 'scopeGranted'> | null,
  ): Prisma.UpstreamOAuthStateUpdateManyMutationInput {
    const now = Date.now();
    return {
      status: 'CONNECTED',
      accessTokenSealed: this.secretBox.seal(tokens.accessToken, accessAad(profileId)),
      ...(tokens.refreshToken
        ? {
            refreshTokenSealed: this.secretBox.seal(
              tokens.refreshToken,
              refreshAad(profileId),
            ),
          }
        : {}),
      tokenType: tokens.tokenType,
      expiresAt:
        tokens.expiresIn === null ? null : new Date(now + tokens.expiresIn * 1000),
      scopeGranted: tokens.scope ?? previous?.scopeGranted ?? null,
      lastError: null,
      failures: 0,
      retryAfter: null,
      lastRefreshedAt: new Date(now),
    };
  }

  private read(profile: OAuthProfile): Promise<UpstreamOAuthState | null> {
    return this.prisma.upstreamOAuthState.findFirst({
      where: { profileId: profile.id, workspaceId: profile.workspaceId },
    });
  }

  /** The cached token if it stays valid past the skew window. */
  private freshToken(state: UpstreamOAuthState, minValidityMs: number): string | null {
    if (state.status !== 'CONNECTED' || !state.accessTokenSealed) return null;
    if (state.expiresAt === null)
      return this.open(state.accessTokenSealed, accessAad(state.profileId));
    const issued = (state.lastRefreshedAt ?? state.connectedAt)?.getTime();
    const lifetime = issued ? state.expiresAt.getTime() - issued : MAX_SKEW_MS * 2;
    const skew = Math.max(minValidityMs, Math.min(MAX_SKEW_MS, lifetime / 2));
    if (Date.now() >= state.expiresAt.getTime() - skew) return null;
    return this.open(state.accessTokenSealed, accessAad(state.profileId));
  }

  /** The cached token if it hasn't actually expired (inside the skew is fine). */
  private unexpiredToken(state: UpstreamOAuthState): string | null {
    if (state.status !== 'CONNECTED' || !state.accessTokenSealed) return null;
    if (state.expiresAt !== null && state.expiresAt.getTime() <= Date.now())
      return null;
    return this.open(state.accessTokenSealed, accessAad(state.profileId));
  }

  private open(sealed: string, aad: string): string {
    try {
      return this.secretBox.open(sealed, aad);
    } catch (error) {
      if (error instanceof SecretBoxError) {
        throw new AppException('CREDENTIAL_UNAVAILABLE', {
          details: { reason: error.reason },
        });
      }
      throw error;
    }
  }
}
