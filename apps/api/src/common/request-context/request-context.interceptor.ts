import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Observable } from 'rxjs';
import type { WorkspaceScopedRequest } from '../../authz/workspace-context';
import { RequestContext, type RequestContextData } from './request-context';

const MAX_USER_AGENT_LENGTH = 512;

/**
 * Runs the handler inside an AsyncLocalStorage scope. Done as an interceptor
 * (after guards and body parsing) because callback-style Express middleware
 * can lose the async context.
 */
@Injectable()
export class RequestContextInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    if (context.getType() !== 'http') {
      return next.handle();
    }
    const request = context.switchToHttp().getRequest<WorkspaceScopedRequest>();
    const userAgent = request.headers['user-agent'];
    const data: RequestContextData = {
      requestId: typeof request.id === 'string' ? request.id : 'unknown',
      ip: request.ip ?? null,
      userAgent:
        typeof userAgent === 'string'
          ? userAgent.slice(0, MAX_USER_AGENT_LENGTH)
          : null,
      principal: request.principal ?? null,
      workspaceId: request.workspace?.workspaceId ?? null,
    };
    return new Observable((subscriber) =>
      RequestContext.run(data, () => next.handle().subscribe(subscriber)),
    );
  }
}
