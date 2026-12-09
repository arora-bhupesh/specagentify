import { z } from 'zod';

/**
 * Stable, machine-readable error codes. Clients branch on `code`, never on
 * `message`. Feature stories append codes here (never rename or reuse one).
 */
export const errorCodes = [
  'BAD_REQUEST',
  'VALIDATION_FAILED',
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'NOT_FOUND',
  'CONFLICT',
  'VERSION_CONFLICT',
  'LIMIT_REACHED',
  'IDEMPOTENCY_KEY_REQUIRED',
  'IDEMPOTENCY_CONFLICT',
  'IDEMPOTENCY_IN_PROGRESS',
  'PAYLOAD_TOO_LARGE',
  'RATE_LIMITED',
  'INTERNAL_ERROR',
  'SERVICE_UNAVAILABLE',
  'OPERATION_NOT_RETRYABLE',
  'OPERATION_NOT_CANCELLABLE',
] as const;

export type ErrorCode = (typeof errorCodes)[number];

export type ErrorCatalogueEntry = {
  status: number;
  message: string;
  hint?: string;
};

/** Default HTTP status, safe message and user-facing hint per code. */
export const errorCatalogue: Record<ErrorCode, ErrorCatalogueEntry> = {
  BAD_REQUEST: { status: 400, message: 'The request could not be processed' },
  VALIDATION_FAILED: {
    status: 400,
    message: 'Validation failed',
    hint: 'Check details.fieldErrors for the fields that need fixing.',
  },
  UNAUTHENTICATED: {
    status: 401,
    message: 'Authentication required',
    hint: 'Sign in again or provide a valid access token.',
  },
  FORBIDDEN: {
    status: 403,
    message: 'You do not have permission to perform this action',
  },
  NOT_FOUND: { status: 404, message: 'Resource not found' },
  CONFLICT: { status: 409, message: 'The request conflicts with the current state' },
  VERSION_CONFLICT: {
    status: 409,
    message: 'This item was changed by someone else',
    hint: 'Reload to see the latest version, then apply your change again.',
  },
  LIMIT_REACHED: {
    status: 409,
    message: 'You have reached the limit for this resource',
    hint: 'Delete something you no longer need, or contact support to raise the limit.',
  },
  IDEMPOTENCY_KEY_REQUIRED: {
    status: 400,
    message: 'An Idempotency-Key header is required for this request',
    hint: 'Send a unique Idempotency-Key header (max 128 characters) per logical operation.',
  },
  IDEMPOTENCY_CONFLICT: {
    status: 409,
    message: 'This Idempotency-Key was already used with a different request',
    hint: 'Generate a new Idempotency-Key for a different request.',
  },
  IDEMPOTENCY_IN_PROGRESS: {
    status: 409,
    message: 'A request with this Idempotency-Key is still being processed',
    hint: 'Retry after a short delay.',
  },
  PAYLOAD_TOO_LARGE: { status: 413, message: 'Request body is too large' },
  RATE_LIMITED: {
    status: 429,
    message: 'Too many requests',
    hint: 'Slow down and retry after the time given in the Retry-After header.',
  },
  INTERNAL_ERROR: {
    status: 500,
    message: 'Something went wrong on our side',
    hint: 'Retry later. If it keeps failing, contact support with the requestId.',
  },
  SERVICE_UNAVAILABLE: {
    status: 503,
    message: 'Service temporarily unavailable',
    hint: 'Retry in a few seconds.',
  },
  OPERATION_NOT_RETRYABLE: {
    status: 409,
    message: 'This operation cannot be retried right now',
    hint: 'Only failed operations can be retried. Ones that ran out of retries need an owner or admin to requeue them.',
  },
  OPERATION_NOT_CANCELLABLE: {
    status: 409,
    message: 'This operation has already finished',
    hint: 'Reload to see its final status.',
  },
};

export function isErrorCode(value: unknown): value is ErrorCode {
  return typeof value === 'string' && (errorCodes as readonly string[]).includes(value);
}

/**
 * Wire shape of every error response. `code` is parsed as a plain string so a
 * client built before a new code was added still parses the body.
 */
export const apiErrorSchema = z.object({
  statusCode: z.number().int(),
  code: z.string().min(1),
  message: z.string(),
  hint: z.string().optional(),
  docsPath: z.string().optional(),
  requestId: z.string(),
  details: z.unknown().optional(),
});

/** What a client parses: `code` may be one it doesn't know yet. */
export type ApiErrorBody = z.infer<typeof apiErrorSchema>;

/** What the API sends: `code` is always from the catalogue. */
export type ApiErrorResponse = Omit<ApiErrorBody, 'code'> & {
  code: ErrorCode;
};

/** `details` of a VALIDATION_FAILED error. Keys are dotted paths (`items.0.name`). */
export const validationErrorDetailsSchema = z.object({
  fieldErrors: z.record(z.string(), z.array(z.string())),
  formErrors: z.array(z.string()),
});

export type ValidationErrorDetails = z.infer<typeof validationErrorDetailsSchema>;

type IssueLike = { path: readonly PropertyKey[]; message: string };

/** Converts Zod issues to `{ fieldErrors, formErrors }` using dotted paths. */
export function toValidationErrorDetails(
  issues: readonly IssueLike[],
): ValidationErrorDetails {
  const fieldErrors: Record<string, string[]> = {};
  const formErrors: string[] = [];
  for (const issue of issues) {
    if (issue.path.length === 0) {
      formErrors.push(issue.message);
      continue;
    }
    const key = issue.path.map((segment) => String(segment)).join('.');
    (fieldErrors[key] ??= []).push(issue.message);
  }
  return { fieldErrors, formErrors };
}
