import {
  type CanActivate,
  type ExecutionContext,
  Injectable,
  Logger,
  UnauthorizedException,
} from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { DEV_AUTH_USER, type AuthUser } from '@specagentify/shared';
import type { Request } from 'express';
import type { AppEnv } from '../config/env';
import { JwtVerifierService } from './jwt-verifier.service';
import { IS_PUBLIC_KEY } from './public.decorator';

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

    const disableAuth = this.config.get('DISABLE_AUTH', { infer: true });
    const request = context.switchToHttp().getRequest<Request & { user?: AuthUser }>();

    if (disableAuth) {
      if (!this.warnedDevAuth) {
        this.logger.warn('DISABLE_AUTH is enabled — using DEV_AUTH_USER');
        this.warnedDevAuth = true;
      }
      request.user = DEV_AUTH_USER;
      return true;
    }

    const header = request.headers.authorization;
    if (!header?.startsWith('Bearer ')) {
      throw new UnauthorizedException('Missing Bearer token');
    }
    const token = header.slice('Bearer '.length);
    request.user = await this.jwtVerifier.verifyBearerToken(token);
    return true;
  }
}
