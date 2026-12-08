import { beforeEach, describe, expect, it, vi } from 'vitest';
import { ApiClientError, apiFetch } from '@/lib/api-client';
import { shouldRetry } from '@/lib/query-client';

vi.mock('@/config/env', () => ({
  webEnv: {
    VITE_API_BASE_URL: '/api',
    VITE_DISABLE_AUTH: true,
  },
}));

function respond(status: number, body: string | null, statusText = '') {
  return new Response(body, {
    status,
    statusText,
    headers: { 'x-request-id': 'req-9' },
  });
}

describe('apiFetch', () => {
  beforeEach(() => {
    vi.stubGlobal('fetch', vi.fn());
  });

  it('calls the relative API path without an auth header when auth is disabled', async () => {
    const fetchMock = vi
      .mocked(fetch)
      .mockResolvedValue(respond(200, '{"status":"ok"}'));
    await expect(apiFetch('/health/live')).resolves.toEqual({ status: 'ok' });
    const [url, init] = fetchMock.mock.calls[0]!;
    expect(url).toBe('/api/health/live');
    expect(new Headers(init?.headers).get('Authorization')).toBeNull();
  });

  it('sends the workspace header and a JSON body only when given', async () => {
    const fetchMock = vi
      .mocked(fetch)
      .mockImplementation(async () => respond(201, '{"id":"p1"}'));
    await apiFetch('/projects', {
      method: 'POST',
      body: { name: 'x' },
      workspaceId: 'ws-1',
    });
    const init = fetchMock.mock.calls[0]![1]!;
    const headers = new Headers(init.headers);
    expect(headers.get('X-Workspace-Id')).toBe('ws-1');
    expect(headers.get('Content-Type')).toBe('application/json');
    expect(init.body).toBe('{"name":"x"}');

    await apiFetch('/auth/me');
    const plain = new Headers(fetchMock.mock.calls[1]![1]!.headers);
    expect(plain.get('X-Workspace-Id')).toBeNull();
    expect(plain.get('Content-Type')).toBeNull();
  });

  it('returns null for empty (204) responses', async () => {
    vi.mocked(fetch).mockResolvedValue(respond(204, null));
    await expect(apiFetch('/x', { method: 'DELETE' })).resolves.toBeNull();
  });

  it('throws ApiClientError with code, requestId and field errors', async () => {
    vi.mocked(fetch).mockResolvedValue(
      respond(
        409,
        JSON.stringify({
          statusCode: 409,
          code: 'CONFLICT',
          message: 'Another project already uses this slug',
          requestId: 'req-42',
          details: { fieldErrors: { slug: ['Already used'] }, formErrors: [] },
        }),
      ),
    );
    const error = await apiFetch('/projects').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({ code: 'CONFLICT', requestId: 'req-42', status: 409 });
    expect((error as ApiClientError).fieldErrors).toEqual({ slug: ['Already used'] });
  });

  it('turns a non-JSON error page into a typed error', async () => {
    vi.mocked(fetch).mockResolvedValue(respond(502, '<html>502</html>', 'Bad Gateway'));
    const error = await apiFetch('/x').catch((e: unknown) => e);
    expect(error).toBeInstanceOf(ApiClientError);
    expect(error).toMatchObject({
      code: 'INTERNAL_ERROR',
      status: 502,
      message: 'Bad Gateway',
      requestId: 'req-9',
    });
  });
});

describe('query retry policy', () => {
  const apiError = (statusCode: number) =>
    new ApiClientError({ statusCode, code: 'X', message: 'x', requestId: 'r' });

  it('never retries client errors', () => {
    expect(shouldRetry(0, apiError(404))).toBe(false);
    expect(shouldRetry(0, apiError(403))).toBe(false);
  });

  it('retries server errors, rate limits and network failures twice', () => {
    expect(shouldRetry(0, apiError(503))).toBe(true);
    expect(shouldRetry(1, apiError(429))).toBe(true);
    expect(shouldRetry(2, apiError(500))).toBe(false);
    expect(shouldRetry(0, new TypeError('Failed to fetch'))).toBe(true);
  });
});
