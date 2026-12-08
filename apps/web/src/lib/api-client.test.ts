import { describe, expect, it, vi, beforeEach } from 'vitest';
import { ApiClientError, apiFetch } from '@/lib/api-client';

vi.mock('@/config/env', () => ({
  webEnv: {
    VITE_API_BASE_URL: '/api',
    VITE_DISABLE_AUTH: true,
  },
}));

describe('apiFetch', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('calls relative api path without auth header when disabled', async () => {
    const fetchMock = vi.mocked(fetch).mockResolvedValue({
      ok: true,
      text: async () => JSON.stringify({ status: 'ok' }),
    } as Response);

    await apiFetch('/health/live');
    expect(fetchMock).toHaveBeenCalled();
    const init = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBeNull();
  });

  it('throws ApiClientError with code and requestId for API errors', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      statusText: 'Conflict',
      text: async () =>
        JSON.stringify({
          statusCode: 409,
          code: 'VERSION_CONFLICT',
          message: 'This item was changed by someone else',
          requestId: 'req-42',
        }),
    } as Response);

    const error = await apiFetch('/things/1').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect((error as ApiClientError).code).toBe('VERSION_CONFLICT');
    expect((error as ApiClientError).requestId).toBe('req-42');
  });

  it('survives a non-JSON error body (e.g. a proxy HTML page)', async () => {
    vi.mocked(fetch).mockResolvedValue({
      ok: false,
      statusText: 'Bad Gateway',
      text: async () => '<html>502</html>',
    } as Response);

    await expect(apiFetch('/x')).rejects.toThrow('Bad Gateway');
  });
});
