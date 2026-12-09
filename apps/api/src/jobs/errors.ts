import { HttpException } from '@nestjs/common';
import { Prisma } from '@specagentify/database';
import { ZodError } from 'zod';
import { AppException } from '../common/errors/app-exception';

/**
 * Errors a job handler throws to steer the runner. Their messages are shown in
 * the Operations UI, so write them for users and never include secrets.
 */
export class RetryableJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
    /** Honour the upstream's `Retry-After` when known. */
    readonly retryAfterMs?: number,
  ) {
    super(message);
    this.name = 'RetryableJobError';
  }
}

export class NonRetryableJobError extends Error {
  constructor(
    readonly code: string,
    message: string,
  ) {
    super(message);
    this.name = 'NonRetryableJobError';
  }
}

/** Thrown by `ctx.throwIfCancelled()`; the runner marks the operation CANCELLED. */
export class JobCancelledError extends Error {
  constructor() {
    super('Cancelled');
    this.name = 'JobCancelledError';
  }
}

export interface ClassifiedError {
  retryable: boolean;
  code: string;
  /** Safe to store and show; never includes raw internals. */
  message: string;
  retryAfterMs?: number;
}

const GENERIC_MESSAGE =
  'Unexpected error while running this job. Support can trace it by the operation id.';

/** Prisma errors that are about the connection or contention, not the data. */
const TRANSIENT_PRISMA_CODES = new Set([
  'P1001', // can't reach database
  'P1002', // database timed out
  'P1008', // operation timed out
  'P1017', // server closed the connection
  'P2024', // pool timeout
  'P2028', // transaction API error (e.g. expired)
  'P2034', // write conflict / deadlock
]);

const TRANSIENT_NETWORK_CODES = new Set([
  'ECONNRESET',
  'ECONNREFUSED',
  'ETIMEDOUT',
  'EAI_AGAIN',
  'EPIPE',
  'UND_ERR_CONNECT_TIMEOUT',
  'UND_ERR_HEADERS_TIMEOUT',
  'UND_ERR_BODY_TIMEOUT',
  'UND_ERR_SOCKET',
]);

/**
 * Retryable: network, 5xx, 429, connection/lock problems — and unknown errors
 * (a bug that keeps failing ends up dead-lettered, which is what the dead
 * letter view is for). Non-retryable: validation, 4xx, constraint violations.
 */
export function classifyJobError(error: unknown): ClassifiedError {
  if (error instanceof RetryableJobError) {
    return {
      retryable: true,
      code: error.code,
      message: safeMessage(error.message),
      retryAfterMs: error.retryAfterMs,
    };
  }
  if (error instanceof NonRetryableJobError) {
    return { retryable: false, code: error.code, message: safeMessage(error.message) };
  }
  if (error instanceof ZodError) {
    return {
      retryable: false,
      code: 'VALIDATION_FAILED',
      message: 'The job input is invalid.',
    };
  }
  if (error instanceof AppException) {
    const status = error.getStatus();
    return {
      retryable: status >= 500 || status === 429,
      code: error.code,
      message: safeMessage(error.message),
    };
  }
  if (error instanceof HttpException) {
    const status = error.getStatus();
    return {
      retryable: status >= 500 || status === 429,
      code: `HTTP_${status}`,
      message: GENERIC_MESSAGE,
    };
  }
  if (error instanceof Prisma.PrismaClientInitializationError) {
    return {
      retryable: true,
      code: 'DATABASE_UNAVAILABLE',
      message: 'The database was unavailable.',
    };
  }
  if (error instanceof Prisma.PrismaClientKnownRequestError) {
    if (TRANSIENT_PRISMA_CODES.has(error.code)) {
      return {
        retryable: true,
        code: 'DATABASE_BUSY',
        message: 'The database was busy or unreachable.',
      };
    }
    return {
      retryable: false,
      code: 'DATA_CONSTRAINT',
      message: 'The job hit a data constraint.',
    };
  }
  const code = (error as { code?: unknown } | null)?.code;
  if (typeof code === 'string' && TRANSIENT_NETWORK_CODES.has(code)) {
    return {
      retryable: true,
      code: 'NETWORK_ERROR',
      message: 'A network error interrupted the job.',
    };
  }
  return { retryable: true, code: 'INTERNAL_ERROR', message: GENERIC_MESSAGE };
}

const MAX_MESSAGE_CODE_POINTS = 4_000;

/**
 * Last line of defence for stored messages: drop URL query strings and
 * credentials, then cap by code point (never split a surrogate pair).
 */
export function safeMessage(message: string): string {
  // Bound the work first (by code point, so no surrogate pair is split), then
  // scrub, then apply the real cap: a URL cut by the cap is already scrubbed.
  const bounded = Array.from(message)
    .slice(0, MAX_MESSAGE_CODE_POINTS * 4)
    .join('');
  // Linear scan (no backtracking regex): scrub every whitespace-separated
  // token that looks like a URL.
  const cleaned = bounded
    .split(/(\s+)/)
    .map((token) => (token.includes('://') ? scrubUrl(token) : token))
    .join('');
  const codePoints = Array.from(cleaned);
  return codePoints.length > MAX_MESSAGE_CODE_POINTS
    ? `${codePoints.slice(0, MAX_MESSAGE_CODE_POINTS - 1).join('')}…`
    : cleaned;
}

/** `scheme://user:pass@host/path?q#f` → `scheme://host/path`. */
function scrubUrl(token: string): string {
  const schemeEnd = token.indexOf('://') + 3;
  let rest = token.slice(schemeEnd);
  const cut = rest.search(/[?#]/);
  if (cut !== -1) rest = rest.slice(0, cut);
  const pathStart = rest.indexOf('/');
  const authority = pathStart === -1 ? rest : rest.slice(0, pathStart);
  const at = authority.lastIndexOf('@');
  if (at !== -1) rest = rest.slice(at + 1);
  return token.slice(0, schemeEnd) + rest;
}
