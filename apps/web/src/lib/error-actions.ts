import { ApiClientError } from '@/lib/api-client';

export type ErrorAction = 'retry' | 'reload' | 'sign-in' | 'go-home' | 'none';

export type DescribedError = {
  title: string;
  description: string;
  action: ErrorAction;
  /** Shown small so support can find the request in logs. */
  requestId?: string;
};

/**
 * Maps a stable API error `code` to copy and the next step the UI offers
 * (03 UX principle 4). Unknown codes fall back to the server's message.
 */
export function describeError(error: unknown): DescribedError {
  if (!(error instanceof ApiClientError)) {
    return {
      title: 'Can’t reach SpecAgentify',
      description: 'Check your connection and try again.',
      action: 'retry',
    };
  }
  const base = { requestId: error.requestId };
  switch (error.code) {
    case 'UNAUTHENTICATED':
      return {
        ...base,
        title: 'Your session has expired',
        description: 'Sign in again to continue.',
        action: 'sign-in',
      };
    case 'FORBIDDEN':
      return {
        ...base,
        title: 'You don’t have access',
        description: error.message,
        action: 'none',
      };
    case 'NOT_FOUND':
      return {
        ...base,
        title: 'Not found',
        description: `${error.message}. It may have been deleted or moved.`,
        action: 'go-home',
      };
    case 'VERSION_CONFLICT':
      return {
        ...base,
        title: 'Someone else changed this',
        description: error.hint ?? 'Reload to see the latest version.',
        action: 'reload',
      };
    case 'RATE_LIMITED':
      return {
        ...base,
        title: 'Too many requests',
        description: 'Wait a few seconds, then try again.',
        action: 'retry',
      };
    case 'INTERNAL_ERROR':
    case 'SERVICE_UNAVAILABLE':
      return {
        ...base,
        title: 'Something went wrong on our side',
        description: 'Try again in a moment.',
        action: 'retry',
      };
    default:
      return {
        ...base,
        title: error.message,
        description: error.hint ?? '',
        action: 'none',
      };
  }
}
