import {
  type CallHandler,
  type ExecutionContext,
  Injectable,
  type NestInterceptor,
} from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Response } from 'express';
import { from, mergeMap, type Observable, of, catchError, throwError } from 'rxjs';
import { principalActor } from '../../auth/principal';
import type { WorkspaceScopedRequest } from '../../authz/workspace-context';
import { AppException } from '../errors/app-exception';
import { hashRequest } from './canonical-json';
import { IDEMPOTENT_METADATA, type IdempotentOptions } from './idempotent.decorator';
import { IdempotencyService } from './idempotency.service';

const KEY_PATTERN = /^[\x21-\x7e]{1,128}$/;
export const IDEMPOTENCY_HEADER = 'idempotency-key';

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  constructor(
    private readonly reflector: Reflector,
    private readonly idempotency: IdempotencyService,
  ) {}

  async intercept(
    context: ExecutionContext,
    next: CallHandler,
  ): Promise<Observable<unknown>> {
    const options = this.reflector.getAllAndOverride<
      Required<IdempotentOptions> | undefined
    >(IDEMPOTENT_METADATA, [context.getHandler(), context.getClass()]);
    if (!options || context.getType() !== 'http') {
      return next.handle();
    }

    const http = context.switchToHttp();
    const request = http.getRequest<WorkspaceScopedRequest>();
    const response = http.getResponse<Response>();

    const key = request.headers[IDEMPOTENCY_HEADER];
    if (key === undefined) {
      if (options.required) throw new AppException('IDEMPOTENCY_KEY_REQUIRED');
      return next.handle();
    }
    if (typeof key !== 'string' || !KEY_PATTERN.test(key)) {
      throw new AppException('VALIDATION_FAILED', {
        details: {
          fieldErrors: {
            'Idempotency-Key': ['Must be 1-128 printable ASCII characters'],
          },
          formErrors: [],
        },
      });
    }
    if (!request.principal) {
      throw new AppException('UNAUTHENTICATED');
    }

    const actor = principalActor(request.principal);
    const path = request.originalUrl;
    const result = await this.idempotency.begin({
      // Scoped per workspace too: a key reused in another workspace must not
      // replay a response that belongs to the first one.
      principalKey: `${actor.actorType}:${actor.actorId}${
        request.workspace ? `@${request.workspace.workspaceId}` : ''
      }`,
      key,
      method: request.method,
      path,
      requestHash: hashRequest(request.method, path, request.body),
    });

    switch (result.kind) {
      case 'replay':
        response.status(result.status);
        response.setHeader('Idempotent-Replayed', 'true');
        return of(result.body);
      case 'conflict':
        throw new AppException('IDEMPOTENCY_CONFLICT');
      case 'in_progress':
        throw new AppException('IDEMPOTENCY_IN_PROGRESS', {
          headers: { 'Retry-After': '1' },
        });
      case 'started': {
        const { recordId } = result;
        return next.handle().pipe(
          mergeMap((body: unknown) =>
            from(this.idempotency.complete(recordId, response.statusCode, body)).pipe(
              mergeMap(() => of(body)),
            ),
          ),
          catchError((error: unknown) =>
            from(this.idempotency.abandon(recordId)).pipe(
              mergeMap(() => throwError(() => error)),
            ),
          ),
        );
      }
    }
  }
}
