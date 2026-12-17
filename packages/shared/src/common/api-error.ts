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
  'IMPORT_IN_PROGRESS',
  'PREVIEW_EXPIRED',
  'SPEC_INVALID',
  'SPEC_TOO_LARGE',
  'SPEC_FETCH_FAILED',
  'TOOL_NAME_TAKEN',
  'TOOL_DEFINITION_UNSAFE',
  'TOOL_REVIEW_REQUIRED',
  'TOOL_NOT_DELETABLE',
  'CREDENTIAL_SCOPE_TAKEN',
  'CREDENTIAL_UNAVAILABLE',
  'UPSTREAM_AUTH_NOT_CONNECTED',
  'UPSTREAM_AUTH_UNAVAILABLE',
  'OAUTH_STATE_INVALID',
  'API_KEY_INVALID',
  'API_KEY_NOT_ROTATABLE',
  'ENVIRONMENT_IN_USE',
  'ENCRYPTION_NOT_CONFIGURED',
  'DEMO_UNAVAILABLE',
  'TOOLSET_IN_USE',
  'TOOLSET_LIMIT',
  'TOOLSET_INSTRUCTIONS_UNSAFE',
  'POLICY_LIMIT',
  'POLICY_CONTENT_UNSAFE',
  'HOOK_LIMIT',
  'MFA_REQUIRED',
  'INVITE_INVALID',
  'INVITE_EMAIL_MISMATCH',
  'ALREADY_MEMBER',
  'LAST_OWNER',
  'PERSONAL_WORKSPACE',
  'AI_NOT_CONFIGURED',
  'AI_NOT_ENABLED',
  'AI_BUDGET_EXHAUSTED',
  'ENRICHMENT_IN_PROGRESS',
  'NOTHING_TO_ENRICH',
  'EVAL_IN_PROGRESS',
  'EVAL_NOT_RUNNABLE',
  'EVAL_SUITE_LIMIT',
  'EVAL_LIVE_NOT_ALLOWED',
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
  AI_NOT_CONFIGURED: {
    status: 409,
    message: 'This server has no AI provider',
    hint: 'Whoever runs the server can add one with LLM_API_KEY.',
  },
  AI_NOT_ENABLED: {
    status: 409,
    message: 'AI features are off for this workspace',
    hint: 'An owner can turn them on in workspace settings.',
  },
  AI_BUDGET_EXHAUSTED: {
    status: 409,
    message: 'This month’s AI budget is used up',
    hint: 'It resets on the first day of next month (UTC).',
  },
  ENRICHMENT_IN_PROGRESS: {
    status: 409,
    message: 'An AI run is already in progress for this project',
    hint: 'Wait for it to finish, or cancel it in Operations.',
  },
  NOTHING_TO_ENRICH: {
    status: 409,
    message: 'There are no tools to improve',
    hint: 'Tools must be enabled and not waiting for review.',
  },
  EVAL_IN_PROGRESS: {
    status: 409,
    message: 'An evaluation is already in progress for this project',
    hint: 'Wait for it to finish, or cancel it in Operations.',
  },
  EVAL_NOT_RUNNABLE: {
    status: 409,
    message: 'This evaluation can’t run',
    hint: 'It needs at least one task and between 1 and 128 enabled tools. Pick a toolset if the project has more.',
  },
  EVAL_SUITE_LIMIT: {
    status: 409,
    message: 'This project has the most evaluation suites it can have',
    hint: 'Delete a suite you no longer need.',
  },
  EVAL_LIVE_NOT_ALLOWED: {
    status: 409,
    message: 'Live evaluations are off for this workspace',
    hint: 'An owner can turn them on in workspace settings.',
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
  IMPORT_IN_PROGRESS: {
    status: 409,
    message: 'Another import is already running for this project',
    hint: 'Wait for it to finish (see Operations), then run the preview again.',
  },
  PREVIEW_EXPIRED: {
    status: 409,
    message: 'This preview is no longer valid',
    hint: 'Run the preview again to see the current changes.',
  },
  SPEC_INVALID: {
    status: 400,
    message: 'This is not a valid OpenAPI document',
    hint: 'Use an OpenAPI 3.x or Swagger 2.0 document in JSON or YAML.',
  },
  SPEC_TOO_LARGE: {
    status: 413,
    message: 'The spec is too large',
    hint: 'Specs can be up to 10 MB. Paste is limited to about 900 KB; upload larger files.',
  },
  TOOL_NAME_TAKEN: {
    status: 409,
    message: 'Another tool in this project already uses this name',
    hint: 'Pick a different name.',
  },
  TOOL_DEFINITION_UNSAFE: {
    status: 400,
    message: 'This change looks like an attempt to instruct the AI agent',
    hint: 'Describe what the tool does; do not tell the agent what to do or hide instructions.',
  },
  TOOL_REVIEW_REQUIRED: {
    status: 409,
    message: 'This tool must be reviewed before it can be enabled',
    hint: 'Check its description and parameters, then mark it as reviewed.',
  },
  CREDENTIAL_SCOPE_TAKEN: {
    status: 409,
    message: 'Another active credential already applies to this scope',
    hint: 'Deactivate the other one, or limit this one to a tool or environment.',
  },
  API_KEY_INVALID: {
    status: 401,
    message: 'The API key is missing, invalid, expired or revoked',
    hint: 'Send "Authorization: Bearer sa_live_…" with an active key from the API keys page.',
  },
  API_KEY_NOT_ROTATABLE: {
    status: 409,
    message: 'Only active keys can be rotated',
    hint: 'Create a new key instead.',
  },
  ENCRYPTION_NOT_CONFIGURED: {
    status: 400,
    message: 'Encryption keys are not configured on this server',
    hint: 'Ask an operator to set SECRETS_ENCRYPTION_KEYS, then turn encryption on.',
  },
  ENVIRONMENT_IN_USE: {
    status: 409,
    message: 'API keys are limited to this environment',
    hint: 'Change or revoke those keys first, then delete the environment.',
  },
  UPSTREAM_AUTH_NOT_CONNECTED: {
    status: 409,
    message: 'The OAuth credential isn’t connected',
    hint: 'Reconnect it on the project’s Credentials page.',
  },
  UPSTREAM_AUTH_UNAVAILABLE: {
    status: 503,
    message: 'The OAuth token endpoint is unavailable',
    hint: 'Try again shortly.',
  },
  OAUTH_STATE_INVALID: {
    status: 400,
    message: 'This sign-in link has expired or was already used',
    hint: 'Start Connect again from the Credentials page.',
  },
  CREDENTIAL_UNAVAILABLE: {
    status: 503,
    message: 'The stored credential can’t be decrypted',
    hint: 'An encryption key may be missing. Re-enter the secret, or ask an admin to check the keys.',
  },
  TOOL_NOT_DELETABLE: {
    status: 409,
    message: 'Tools that are still in the spec can’t be deleted',
    hint: 'Disable it instead; delete it after a re-import removes it from the spec.',
  },
  SPEC_FETCH_FAILED: {
    status: 422,
    message: 'The spec could not be downloaded',
    hint: 'Check that the URL is public and returns the spec, or upload the file instead.',
  },
  DEMO_UNAVAILABLE: {
    status: 400,
    message: 'The demo API isn’t available on this server',
    hint: 'Import your own spec instead.',
  },
  TOOLSET_IN_USE: {
    status: 409,
    message: 'API keys or policies are limited to this toolset',
    hint: 'Edit or revoke those keys, and edit those policies, then delete the toolset.',
  },
  TOOLSET_LIMIT: {
    status: 409,
    message: 'This project has the maximum number of toolsets',
    hint: 'Delete a toolset you no longer use.',
  },
  TOOLSET_INSTRUCTIONS_UNSAFE: {
    status: 400,
    message:
      'The toolset’s name or instructions look like instructions to hijack an agent',
    hint: 'Remove hidden characters and text telling the agent to ignore its rules.',
  },
  POLICY_LIMIT: {
    status: 409,
    message: 'This workspace has the maximum number of policies',
    hint: 'Delete or merge policies you no longer need.',
  },
  POLICY_CONTENT_UNSAFE: {
    status: 400,
    message: 'The policy’s name or text looks like an attempt to hijack an agent',
    hint: 'Remove hidden characters and text telling the agent to ignore its rules.',
  },
  HOOK_LIMIT: {
    status: 409,
    message: 'Too many hooks',
    hint: 'Delete or merge hooks you no longer need.',
  },
  MFA_REQUIRED: {
    status: 403,
    message: 'This workspace requires two-factor authentication',
    hint: 'Set up or verify two-factor authentication on your account security page.',
  },
  INVITE_INVALID: {
    status: 404,
    message: 'This invite link is not valid',
    hint: 'It may have expired, been used or been revoked. Ask for a new invite.',
  },
  INVITE_EMAIL_MISMATCH: {
    status: 403,
    message: 'This invite is for a different email address',
    hint: 'Sign in with the invited address, or ask for an invite to this one.',
  },
  ALREADY_MEMBER: {
    status: 409,
    message: 'This person is already a member of the workspace',
  },
  LAST_OWNER: {
    status: 409,
    message: 'A workspace needs at least one owner',
    hint: 'Make someone else an owner first.',
  },
  PERSONAL_WORKSPACE: {
    status: 409,
    message: 'Personal workspaces can’t be shared or deleted',
    hint: 'Create a team workspace to invite people.',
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
