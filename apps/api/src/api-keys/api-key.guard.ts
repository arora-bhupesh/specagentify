import {
  applyDecorators,
  type CanActivate,
  createParamDecorator,
  type ExecutionContext,
  Injectable,
  Logger,
  SetMetadata,
  UseGuards,
} from '@nestjs/common';
import type { ApiKeyPrincipal, AuthenticatedRequest } from '../auth/principal';
import { ROUTE_ACCESS_KEY, type RouteAccess } from '../authz/authz.decorators';
import { AppException } from '../common/errors/app-exception';
import { RequestContext } from '../common/request-context/request-context';
import { ApiKeyAuthService, ApiKeyRejected } from './api-key-auth.service';

/** Authenticates an agent by `Authorization: Bearer sa_…`. */
@Injectable()
export class ApiKeyGuard implements CanActivate {
  private readonly logger = new Logger(ApiKeyGuard.name);

  constructor(private readonly auth: ApiKeyAuthService) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const request = context.switchToHttp().getRequest<AuthenticatedRequest>();
    try {
      const principal = await this.auth.authenticate(
        request.headers.authorization,
        request.ip ?? null,
      );
      request.principal = principal;
      const store = RequestContext.get();
      if (store) {
        store.principal = principal;
        store.workspaceId = principal.workspaceId;
      }
      return true;
    } catch (error) {
      if (error instanceof ApiKeyRejected) {
        // The reason is for operators; callers learn nothing about the key.
        this.logger.warn(`API key refused (${error.reason})`);
        throw new AppException('API_KEY_INVALID', {
          headers: { 'WWW-Authenticate': 'Bearer realm="specagentify"' },
        });
      }
      throw error;
    }
  }
}

/** Route reachable only with an agent API key (no user session). */
export const ApiKeyAuth = () =>
  applyDecorators(
    SetMetadata<string, RouteAccess>(ROUTE_ACCESS_KEY, { kind: 'apiKey' }),
    UseGuards(ApiKeyGuard),
  );

export const CurrentApiKey = createParamDecorator(
  (_data: unknown, context: ExecutionContext): ApiKeyPrincipal => {
    const principal = context
      .switchToHttp()
      .getRequest<AuthenticatedRequest>().principal;
    if (principal?.kind !== 'apiKey') throw new AppException('API_KEY_INVALID');
    return principal;
  },
);
