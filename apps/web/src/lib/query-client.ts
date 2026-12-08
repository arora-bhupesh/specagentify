import { QueryClient } from '@tanstack/react-query';
import { ApiClientError } from '@/lib/api-client';

/** Client errors won't succeed on retry; rate limits and 5xx might. */
export function shouldRetry(failureCount: number, error: unknown): boolean {
  if (error instanceof ApiClientError) {
    const retriable = error.status >= 500 || error.status === 429;
    return retriable && failureCount < 2;
  }
  return failureCount < 2;
}

export function createQueryClient(): QueryClient {
  return new QueryClient({
    defaultOptions: {
      queries: {
        staleTime: 30_000,
        gcTime: 5 * 60_000,
        retry: shouldRetry,
        refetchOnWindowFocus: true,
      },
      mutations: {
        retry: false,
      },
    },
  });
}
