import { describe, expect, it, vi, beforeEach } from 'vitest';
import { apiFetch } from '@/lib/api-client';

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

    await apiFetch('/health');
    expect(fetchMock).toHaveBeenCalled();
    const init = fetchMock.mock.calls[0]?.[1];
    const headers = new Headers(init?.headers);
    expect(headers.get('Authorization')).toBeNull();
  });
});
