import { createParamDecorator, type ExecutionContext } from '@nestjs/common';
import type { AuthUser } from '@specagentify/shared';
import { AppException } from '../common/errors/app-exception';
import type { AuthenticatedRequest, Principal } from './principal';

export const CurrentUser = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): AuthUser => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.user) {
      throw new AppException('UNAUTHENTICATED');
    }
    return request.user;
  },
);

/** The authenticated actor (user today; API key / OAuth client later). */
export const CurrentPrincipal = createParamDecorator(
  (_data: unknown, ctx: ExecutionContext): Principal => {
    const request = ctx.switchToHttp().getRequest<AuthenticatedRequest>();
    if (!request.principal) {
      throw new AppException('UNAUTHENTICATED');
    }
    return request.principal;
  },
);
