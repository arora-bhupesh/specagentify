import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { DEV_AUTH_USER } from '@specagentify/shared';
import { AppException } from '../common/errors/app-exception';
import type { AppEnv } from '../config/env';
import { JwtVerifierService } from './jwt-verifier.service';
import type { AuthenticatedRequest, UserPrincipal } from './principal';
import { IS_PUBLIC_KEY } from './public.decorator';
import { ROUTE_ACCESS_KEY, type RouteAccess } from '../authz/authz.decorators';

const DEV_PRINCIPAL: UserPrincipal = {
  kind: 'user',
  userId: DEV_AUTH_USER.id,
  email: DEV_AUTH_USER.email,
  aal: null,
  amr: [],
  sessionId: null,
  isDevBypass: true,
};

/** Global guard: every route needs a valid user session unless `@Public()`. */
@Injectable()
export class SupabaseAuthGuard implements CanActivate {
  private readonly logger = new Logger(SupabaseAuthGuard.name);
  private warnedDevAuth = false;

  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<AppEnv, true>,
    private readonly jwtVerifier: JwtVerifierService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const isPublic = this.reflector.getAllAndOverride<boolean>(IS_PUBLIC_KEY, [
      context.getHandler(),
      context.getClass(),
    ]);
    if (isPublic) {
      return true;
    }
    // Agent routes authenticate with an API key, not a user session.
    const access = this.reflector.getAllAndOverride<RouteAccess | undefined>(
      ROUTE_ACCESS_KEY,
      [context.getHandler(), context.getClass()],
    );
    if (access?.kind === 'apiKey') {
      return true;
    }

    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();

    if (this.config.get('DISABLE_AUTH', { infer: true })) {
      if (!this.warnedDevAuth) {
        this.logger.warn(
          'DISABLE_AUTH is enabled — every request runs as DEV_AUTH_USER',
        );
        this.warnedDevAuth = true;
      }
      request.user = DEV_AUTH_USER;
      request.principal = DEV_PRINCIPAL;
      return true;
    }

    const token = extractBearerToken(request.headers.authorization);
    if (!token) {
      throw new AppException('UNAUTHENTICATED', {
        message: 'Missing bearer token',
        headers: { 'WWW-Authenticate': 'Bearer' },
      });
    }
    const session = await this.jwtVerifier.verifyBearerToken(token);
    request.user = session.user;
    request.principal = session.principal;
    return true;
  }
}

export function extractBearerToken(header: string | undefined): string | null {
  if (!header) return null;
  const match = /^Bearer\s+(\S+)\s*$/i.exec(header);
  return match?.[1] ?? null;
}
