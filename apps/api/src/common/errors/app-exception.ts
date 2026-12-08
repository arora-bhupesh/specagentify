import { HttpException } from '@nestjs/common';
import { errorCatalogue, type ErrorCode } from '@specagentify/shared';

export type AppExceptionOptions = {
  /** Safe, user-facing message. Defaults to the catalogue message. */
  message?: string;
  hint?: string;
  details?: unknown;
  /** Response headers, e.g. `Retry-After` or `WWW-Authenticate`. */
  headers?: Record<string, string>;
  /** Overrides the catalogue status (rarely needed). */
  status?: number;
  /** Internal cause; logged server-side, never sent to the client. */
  cause?: unknown;
};

/**
 * The one exception type feature code throws for expected failures. Carries a
 * stable `code` from the shared catalogue; the global filter renders it.
 */
export class AppException extends HttpException {
  readonly code: ErrorCode;
  readonly hint?: string;
  readonly details?: unknown;
  readonly headers: Record<string, string>;

  constructor(code: ErrorCode, options: AppExceptionOptions = {}) {
    const entry = errorCatalogue[code];
    const message = options.message ?? entry.message;
    super(message, options.status ?? entry.status, { cause: options.cause });
    this.code = code;
    this.hint = options.hint ?? entry.hint;
    this.details = options.details;
    this.headers = options.headers ?? {};
  }
}
