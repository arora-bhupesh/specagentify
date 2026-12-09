import {
  type ArgumentsHost,
  Catch,
  type ExceptionFilter,
  HttpException,
  HttpStatus,
  Logger,
} from '@nestjs/common';
import { SpanStatusCode, trace } from '@opentelemetry/api';
import {
  type ApiErrorResponse,
  errorCatalogue,
  type ErrorCode,
} from '@specagentify/shared';
import type { Request, Response } from 'express';
import { AppException } from '../errors/app-exception';

const STATUS_TO_CODE: Record<number, ErrorCode> = {
  400: 'BAD_REQUEST',
  401: 'UNAUTHENTICATED',
  403: 'FORBIDDEN',
  404: 'NOT_FOUND',
  405: 'NOT_FOUND',
  409: 'CONFLICT',
  413: 'PAYLOAD_TOO_LARGE',
  429: 'RATE_LIMITED',
  503: 'SERVICE_UNAVAILABLE',
};

type NormalizedError = {
  status: number;
  code: ErrorCode;
  message: string;
  hint?: string;
  details?: unknown;
  headers: Record<string, string>;
};

/** Errors raised by Express body-parser before Nest sees the request. */
function isBodyParserError(
  exception: unknown,
): exception is { type: string; status: number } {
  if (typeof exception !== 'object' || exception === null) return false;
  const candidate = exception as { type?: unknown; status?: unknown };
  return (
    typeof candidate.type === 'string' &&
    candidate.type.startsWith('entity.') &&
    typeof candidate.status === 'number'
  );
}

export function normalizeException(exception: unknown): NormalizedError {
  if (exception instanceof AppException) {
    return {
      status: exception.getStatus(),
      code: exception.code,
      message: exception.message,
      hint: exception.hint,
      details: exception.details,
      headers: exception.headers,
    };
  }

  if (exception instanceof HttpException) {
    const status = exception.getStatus();
    const code =
      STATUS_TO_CODE[status] ?? (status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST');
    // Framework exceptions (404 route, 429 throttler, …): use the catalogue
    // message so internal wording never leaks.
    return {
      status,
      code,
      message:
        status >= 500
          ? errorCatalogue.INTERNAL_ERROR.message
          : errorCatalogue[code].message,
      hint: errorCatalogue[code].hint,
      headers: {},
    };
  }

  if (isBodyParserError(exception)) {
    if (exception.type === 'entity.too.large') {
      return {
        status: 413,
        code: 'PAYLOAD_TOO_LARGE',
        message: errorCatalogue.PAYLOAD_TOO_LARGE.message,
        headers: {},
      };
    }
    if (exception.type === 'entity.parse.failed') {
      return {
        status: 400,
        code: 'BAD_REQUEST',
        message: 'Request body is not valid JSON',
        headers: {},
      };
    }
    return {
      status: 400,
      code: 'BAD_REQUEST',
      message: errorCatalogue.BAD_REQUEST.message,
      headers: {},
    };
  }

  return {
    status: HttpStatus.INTERNAL_SERVER_ERROR,
    code: 'INTERNAL_ERROR',
    message: errorCatalogue.INTERNAL_ERROR.message,
    hint: errorCatalogue.INTERNAL_ERROR.hint,
    headers: {},
  };
}

/**
 * Renders every error as `ApiErrorResponse` with a stable `code` and the
 * request id. 5xx details stay server-side (logged + recorded on the active trace span).
 */
@Catch()
export class HttpExceptionFilter implements ExceptionFilter {
  private readonly logger = new Logger('HttpExceptionFilter');

  catch(exception: unknown, host: ArgumentsHost): void {
    const ctx = host.switchToHttp();
    const response = ctx.getResponse<Response>();
    const request = ctx.getRequest<Request & { id?: string }>();
    const normalized = normalizeException(exception);
    const requestId = typeof request.id === 'string' ? request.id : 'unknown';

    if (normalized.status >= 500) {
      this.logger.error(
        { err: exception, requestId, method: request.method, path: request.path },
        'Unhandled error',
      );
      const span = trace.getActiveSpan();
      span?.recordException(exception instanceof Error ? exception : String(exception));
      span?.setStatus({ code: SpanStatusCode.ERROR });
    }

    if (response.headersSent) {
      return;
    }

    for (const [name, value] of Object.entries(normalized.headers)) {
      response.setHeader(name, value);
    }

    const payload: ApiErrorResponse = {
      statusCode: normalized.status,
      code: normalized.code,
      message: normalized.message,
      requestId,
      ...(normalized.hint ? { hint: normalized.hint } : {}),
      ...(normalized.details !== undefined ? { details: normalized.details } : {}),
    };

    response.status(normalized.status).json(payload);
  }
}
