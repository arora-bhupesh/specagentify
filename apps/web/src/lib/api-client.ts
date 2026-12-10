import {
  apiErrorSchema,
  type ApiErrorBody,
  WORKSPACE_HEADER,
} from '@specagentify/shared';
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

  get status(): number {
    return this.body.statusCode;
  }

  get requestId(): string {
    return this.body.requestId;
  }

  get hint(): string | undefined {
    return this.body.hint;
  }

  /** `details.fieldErrors` of a validation/conflict error, keyed by dotted path. */
  get fieldErrors(): Record<string, string[]> {
    const details = this.body.details as { fieldErrors?: unknown } | undefined;
    const fieldErrors = details?.fieldErrors;
    return fieldErrors && typeof fieldErrors === 'object'
      ? (fieldErrors as Record<string, string[]>)
      : {};
  }
}

export function isApiError(error: unknown, code?: string): error is ApiClientError {
  return error instanceof ApiClientError && (code === undefined || error.code === code);
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text) as unknown;
  } catch {
    return null;
  }
}

async function authHeaders(): Promise<Record<string, string>> {
  if (webEnv.VITE_DISABLE_AUTH) {
    return {};
  }
  const supabase = getSupabaseClient();
  const { data } = (await supabase?.auth.getSession()) ?? { data: { session: null } };
  const token = data.session?.access_token;
  return token ? { Authorization: `Bearer ${token}` } : {};
}

export type ApiRequestInit = Omit<RequestInit, 'body'> & {
  /** Serialised as JSON. */
  body?: unknown;
  /**
   * Workspace the request acts in. Passed per call (never global state) so a
   * request started before a workspace switch can't land in the wrong one.
   */
  workspaceId?: string | null;
};

async function send(
  path: string,
  init: ApiRequestInit,
  accept: string,
): Promise<Response> {
  const { body, workspaceId, ...rest } = init;
  const base = webEnv.VITE_API_BASE_URL.replace(/\/$/, '');
  const url = `${base}${path.startsWith('/') ? path : `/${path}`}`;
  const headers = new Headers(rest.headers);
  for (const [key, value] of Object.entries(await authHeaders()))
    headers.set(key, value);
  if (workspaceId) headers.set(WORKSPACE_HEADER, workspaceId);
  if (body !== undefined) headers.set('Content-Type', 'application/json');
  headers.set('Accept', accept);
  return fetch(url, {
    ...rest,
    headers,
    body: body === undefined ? undefined : JSON.stringify(body),
  });
}

function errorFrom(response: Response, json: unknown): ApiClientError {
  const parsed = apiErrorSchema.safeParse(json);
  if (parsed.success) return new ApiClientError(parsed.data);
  return new ApiClientError({
    statusCode: response.status,
    code: response.status >= 500 ? 'INTERNAL_ERROR' : 'BAD_REQUEST',
    message: response.statusText || 'Request failed',
    requestId: response.headers.get('x-request-id') ?? 'unknown',
  });
}

export async function apiFetch<T>(path: string, init: ApiRequestInit = {}): Promise<T> {
  const response = await send(path, init, 'application/json');
  const text = await response.text();
  const json = text ? parseJson(text) : null;
  if (!response.ok) throw errorFrom(response, json);
  return json as T;
}

/** A file from the API (exports), with the same auth and errors as `apiFetch`. */
export async function apiDownload(
  path: string,
  init: ApiRequestInit = {},
): Promise<Blob> {
  const response = await send(path, init, '*/*');
  if (!response.ok) {
    const text = await response.text();
    throw errorFrom(response, text ? parseJson(text) : null);
  }
  return response.blob();
}
