import { apiErrorSchema, type ApiErrorBody } from '@specagentify/shared';
import { webEnv } from '@/config/env';
import { getSupabaseClient } from '@/lib/supabase';

/** An error response from the API, with its stable `code` and `requestId`. */
export class ApiClientError extends Error {
  constructor(public readonly body: ApiErrorBody) {
    super(body.message);
    this.name = 'ApiClientError';
  }

  get code(): string {
    return this.body.code;
  }

  get requestId(): string {
    return this.body.requestId;
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function authHeaders(): Promise<HeadersInit> {
  if (webEnv.VITE_DISABLE_AUTH) {
    return {};
  }
  const supabase = getSupabaseClient();
  const { data } = await supabase!.auth.getSession();
  const token = data.session?.access_token;
  if (!token) {
    return {};
  }
  return { Authorization: `Bearer ${token}` };
}

export async function apiFetch<T>(path: string, init?: RequestInit): Promise<T> {
  const base = webEnv.VITE_API_BASE_URL.replace(/\/$/, '');
  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;
  const headers = new Headers(init?.headers);
  const auth = await authHeaders();
  Object.entries(auth).forEach(([key, value]) => headers.set(key, value));
  if (init?.body && !headers.has('Content-Type')) {
    headers.set('Content-Type', 'application/json');
  }

  const response = await fetch(url, { ...init, headers });
  const text = await response.text();
  const json = text ? parseJson(text) : null;

  if (!response.ok) {
    const parsed = apiErrorSchema.safeParse(json);
    if (parsed.success) {
      throw new ApiClientError(parsed.data);
    }
    throw new Error(response.statusText || 'Request failed');
  }

  return json as T;
}
