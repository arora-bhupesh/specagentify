import { Inject, Injectable, Logger } from '@nestjs/common';
import { type AuthUser, authUserSchema } from '@specagentify/shared';
import {
  errors as joseErrors,
  jwtVerify,
  type JWTPayload,
  type JWTVerifyGetKey,
  type JWTVerifyOptions,
} from 'jose';
import { AppException } from '../common/errors/app-exception';
import type { UserPrincipal } from './principal';

export const JWT_VERIFICATION_CONFIG = Symbol('JWT_VERIFICATION_CONFIG');

/** Asymmetric algorithms Supabase signing keys use. Never `none`/HS*. */
export const ASYMMETRIC_ALGORITHMS = ['ES256', 'RS256'] as const;

export type JwtVerificationConfig =
  | {
      mode: 'jwks';
      keys: JWTVerifyGetKey;
      issuer: string;
      audience: string;
    }
  | {
      /** Legacy shared secret. Local development only (blocked in production by env validation). */
      mode: 'hs256';
      secret: Uint8Array;
      issuer?: string;
      audience: string;
    }
  | { mode: 'disabled' };

/** Internal reason, logged only. Clients always get a generic 401. */
export type JwtFailureReason =
  | 'TOKEN_MISSING_CLAIMS'
  | 'TOKEN_EXPIRED'
  | 'TOKEN_NOT_YET_VALID'
  | 'TOKEN_INVALID_ISSUER'
  | 'TOKEN_INVALID_AUDIENCE'
  | 'TOKEN_INVALID_CLAIMS'
  | 'TOKEN_ALG_NOT_ALLOWED'
  | 'TOKEN_BAD_SIGNATURE'
  | 'TOKEN_UNKNOWN_KEY'
  | 'TOKEN_MALFORMED'
  | 'TOKEN_TOO_LARGE'
  /** An MCP client's token (S19) presented to the user API. */
  | 'TOKEN_CLIENT_NOT_ALLOWED'
  /** A user session presented where only an MCP client token is accepted. */
  | 'TOKEN_CLIENT_REQUIRED'
  | 'TOKEN_INVALID';

export type VerifiedSession = {
  user: AuthUser;
  principal: UserPrincipal;
};

/** Who an MCP client's token (S19) speaks for; what it may do is our grant's call. */
export type VerifiedAgentToken = {
  userId: string;
  clientId: string;
  aal: UserPrincipal['aal'];
  expiresAt: Date;
};

const MAX_TOKEN_LENGTH = 8 * 1024;
const CLOCK_TOLERANCE_SECONDS = 30;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

type SupabaseClaims = JWTPayload & {
  email?: unknown;
  aal?: unknown;
  amr?: unknown;
  session_id?: unknown;
  /** Set by the Supabase OAuth 2.1 server on tokens it issues to clients. */
  client_id?: unknown;
  user_metadata?: { display_name?: unknown; full_name?: unknown; avatar_url?: unknown };
};

/** An MCP client token was refused; the MCP guard answers with its own challenge. */
export class AgentTokenRejected extends Error {
  constructor(readonly reason: JwtFailureReason) {
    super(`Agent token rejected: ${reason}`);
    this.name = 'AgentTokenRejected';
  }
}

export class JwtVerificationError extends Error {
  constructor(readonly reason: JwtFailureReason) {
    super(reason);
    this.name = 'JwtVerificationError';
  }
}

export function classifyJoseError(error: unknown): JwtFailureReason {
  if (error instanceof JwtVerificationError) return error.reason;
  if (error instanceof joseErrors.JWTExpired) return 'TOKEN_EXPIRED';
  if (error instanceof joseErrors.JWTClaimValidationFailed) {
    switch (error.claim) {
      case 'iss':
        return 'TOKEN_INVALID_ISSUER';
      case 'aud':
        return 'TOKEN_INVALID_AUDIENCE';
      case 'nbf':
        return 'TOKEN_NOT_YET_VALID';
      default:
        return error.reason === 'missing'
          ? 'TOKEN_MISSING_CLAIMS'
          : 'TOKEN_INVALID_CLAIMS';
    }
  }
  if (error instanceof joseErrors.JOSEAlgNotAllowed) return 'TOKEN_ALG_NOT_ALLOWED';
  if (error instanceof joseErrors.JWSSignatureVerificationFailed)
    return 'TOKEN_BAD_SIGNATURE';
  if (error instanceof joseErrors.JWKSNoMatchingKey) return 'TOKEN_UNKNOWN_KEY';
  if (
    error instanceof joseErrors.JWSInvalid ||
    error instanceof joseErrors.JWTInvalid
  ) {
    return 'TOKEN_MALFORMED';
  }
  return 'TOKEN_INVALID';
}

function isJwksUnavailable(error: unknown): boolean {
  return (
    error instanceof joseErrors.JWKSTimeout ||
    error instanceof joseErrors.JWKSInvalid ||
    (error instanceof Error &&
      error.name === 'TypeError' &&
      /fetch/i.test(error.message))
  );
}

function asString(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

/** Supabase sends `amr` as `[{ method, timestamp }]`; plain strings also accepted. */
function readAmr(value: unknown): string[] {
  if (!Array.isArray(value)) return [];
  return value
    .map((entry: unknown) => {
      if (typeof entry === 'string') return entry;
      if (typeof entry === 'object' && entry !== null && 'method' in entry) {
        return asString((entry as { method: unknown }).method);
      }
      return null;
    })
    .filter((method): method is string => method !== null);
}

function isHttpUrl(value: string): boolean {
  try {
    const url = new URL(value);
    return url.protocol === 'https:' || url.protocol === 'http:';
  } catch {
    return false;
  }
}

function readAal(value: unknown): UserPrincipal['aal'] {
  return value === 'aal1' || value === 'aal2' ? value : null;
}

/**
 * Verifies Supabase access tokens: pinned algorithms, issuer, audience,
 * required `exp`/`sub`, ≤30 s clock skew. Failure reasons are logged; the
 * client always receives the same 401.
 */
@Injectable()
export class JwtVerifierService {
  private readonly logger = new Logger(JwtVerifierService.name);

  constructor(
    @Inject(JWT_VERIFICATION_CONFIG) private readonly config: JwtVerificationConfig,
  ) {}

  /**
   * A person's session for the user API. Tokens the OAuth server issued to an
   * MCP client carry the same issuer and audience, so `client_id` is what
   * keeps an agent from acting as the person across the whole API.
   */
  async verifyBearerToken(token: string): Promise<VerifiedSession> {
    return this.guard(async () => {
      const payload = await this.verify(token);
      if ('client_id' in payload) {
        throw new JwtVerificationError('TOKEN_CLIENT_NOT_ALLOWED');
      }
      return this.toSession(payload);
    });
  }

  /**
   * An MCP client's token (S19): same keys and checks, `client_id` required.
   * Throws `AgentTokenRejected` (the caller builds the MCP 401 challenge) or
   * a 503 when the signing keys can't be loaded.
   */
  async verifyAgentToken(token: string): Promise<VerifiedAgentToken> {
    try {
      const payload = await this.verify(token);
      const clientId = asString(payload.client_id);
      if (!clientId) throw new JwtVerificationError('TOKEN_CLIENT_REQUIRED');
      const userId = asString(payload.sub);
      if (!userId || typeof payload.exp !== 'number') {
        throw new JwtVerificationError('TOKEN_MISSING_CLAIMS');
      }
      // Both are looked up in uuid/varchar columns: refuse anything else here.
      if (!UUID.test(userId) || clientId.length > 255) {
        throw new JwtVerificationError('TOKEN_INVALID_CLAIMS');
      }
      return {
        userId,
        clientId,
        aal: readAal(payload.aal),
        expiresAt: new Date(payload.exp * 1000),
      };
    } catch (error) {
      if (error instanceof AppException) throw error;
      this.throwIfKeysUnavailable(error);
      throw new AgentTokenRejected(classifyJoseError(error));
    }
  }

  private throwIfKeysUnavailable(error: unknown): void {
    if (isJwksUnavailable(error)) {
      this.logger.error({ err: error }, 'JWKS unavailable; cannot verify tokens');
      throw new AppException('SERVICE_UNAVAILABLE', {
        headers: { 'Retry-After': '5' },
      });
    }
  }

  /** User-API failure contract: 503 when keys can't load, else a generic 401. */
  private async guard<T>(run: () => Promise<T>): Promise<T> {
    try {
      return await run();
    } catch (error) {
      if (error instanceof AppException) throw error;
      this.throwIfKeysUnavailable(error);
      const reason = classifyJoseError(error);
      const level = reason === 'TOKEN_EXPIRED' ? 'debug' : 'warn';
      this.logger[level]({ reason }, 'Rejected bearer token');
      throw new AppException('UNAUTHENTICATED', {
        message: 'Invalid or expired token',
        headers: { 'WWW-Authenticate': 'Bearer error="invalid_token"' },
      });
    }
  }

  private async verify(token: string): Promise<SupabaseClaims> {
    if (token.length > MAX_TOKEN_LENGTH) {
      throw new JwtVerificationError('TOKEN_TOO_LARGE');
    }
    const base: JWTVerifyOptions = {
      clockTolerance: CLOCK_TOLERANCE_SECONDS,
      requiredClaims: ['exp', 'sub'],
    };

    switch (this.config.mode) {
      case 'jwks': {
        const { payload } = await jwtVerify<SupabaseClaims>(token, this.config.keys, {
          ...base,
          issuer: this.config.issuer,
          audience: this.config.audience,
          algorithms: [...ASYMMETRIC_ALGORITHMS],
        });
        return payload;
      }
      case 'hs256': {
        const { payload } = await jwtVerify<SupabaseClaims>(token, this.config.secret, {
          ...base,
          ...(this.config.issuer ? { issuer: this.config.issuer } : {}),
          audience: this.config.audience,
          algorithms: ['HS256'],
        });
        return payload;
      }
      case 'disabled':
        throw new AppException('UNAUTHENTICATED', {
          message: 'Authentication is not configured',
        });
    }
  }

  private toSession(payload: SupabaseClaims): VerifiedSession {
    const id = asString(payload.sub);
    const email = asString(payload.email);
    if (!id || !email) {
      throw new JwtVerificationError('TOKEN_MISSING_CLAIMS');
    }
    // Profile metadata is user-editable: drop a bad avatar instead of failing auth.
    const avatarCandidate = asString(payload.user_metadata?.avatar_url);
    const avatarUrl =
      avatarCandidate && isHttpUrl(avatarCandidate) ? avatarCandidate : null;
    const displayName =
      asString(payload.user_metadata?.display_name) ??
      asString(payload.user_metadata?.full_name);
    const parsed = authUserSchema.safeParse({
      id,
      email,
      displayName: displayName ? displayName.slice(0, 120) : null,
      avatarUrl,
    });
    if (!parsed.success) {
      throw new JwtVerificationError('TOKEN_INVALID_CLAIMS');
    }
    return {
      user: parsed.data,
      principal: {
        kind: 'user',
        userId: parsed.data.id,
        email: parsed.data.email,
        aal: readAal(payload.aal),
        amr: readAmr(payload.amr),
        sessionId: asString(payload.session_id),
        isDevBypass: false,
      },
    };
  }
}
