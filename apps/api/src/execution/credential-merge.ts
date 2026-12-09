import type { HttpRequestPlan } from '@specagentify/tool-engine';

/** Credential headers an argument must never set (no token passthrough). */
const PASSTHROUGH_HEADERS = new Set(['authorization', 'cookie', 'proxy-authorization']);

export type Credential = {
  headers: Record<string, string>;
  query: Record<string, string>;
};

function decodeKey(raw: string): string {
  try {
    return decodeURIComponent(raw.replace(/\+/g, ' '));
  } catch {
    return raw;
  }
}

/**
 * Puts the credential on the request so it always wins:
 * - argument headers named like a credential header, plus Authorization,
 *   Cookie and Proxy-Authorization, are dropped;
 * - query pairs whose decoded key equals a credential query name are dropped
 *   (this also catches keys spread from exploded object parameters), then the
 *   credential is appended. Other pairs keep their exact encoding.
 */
export function applyCredential(
  plan: Pick<HttpRequestPlan, 'url' | 'headers'>,
  credential: Credential | null,
): { url: string; headers: Map<string, string> } {
  const authHeaders = new Map(
    Object.entries(credential?.headers ?? {}).map(([name, value]) => [
      name.toLowerCase(),
      value,
    ]),
  );
  const headers = new Map<string, string>();
  for (const [name, value] of Object.entries(plan.headers)) {
    const lower = name.toLowerCase();
    if (PASSTHROUGH_HEADERS.has(lower) || authHeaders.has(lower)) continue;
    headers.set(lower, value);
  }
  for (const [name, value] of authHeaders) headers.set(name, value);

  const authQuery = Object.entries(credential?.query ?? {});
  if (authQuery.length === 0) return { url: plan.url, headers };
  const authNames = new Set(authQuery.map(([name]) => name.toLowerCase()));
  const hashAt = plan.url.indexOf('#');
  const withoutHash = hashAt === -1 ? plan.url : plan.url.slice(0, hashAt);
  const queryAt = withoutHash.indexOf('?');
  const base = queryAt === -1 ? withoutHash : withoutHash.slice(0, queryAt);
  const pairs =
    queryAt === -1
      ? []
      : withoutHash
          .slice(queryAt + 1)
          .split('&')
          .filter(Boolean);
  const kept = pairs.filter((pair) => {
    const rawKey = pair.split('=', 1)[0] ?? '';
    return !authNames.has(decodeKey(rawKey).toLowerCase());
  });
  const added = authQuery.map(
    ([name, value]) => `${encodeURIComponent(name)}=${encodeURIComponent(value)}`,
  );
  return { url: `${base}?${[...kept, ...added].join('&')}`, headers };
}

/** The request as shown to people: credential values replaced by •••. */
export function redactedRequest(
  method: string,
  url: string,
  headers: Map<string, string>,
  credential: Credential | null,
  isSensitiveHeader: (name: string) => boolean,
): { method: string; url: string; headers: Record<string, string> } {
  const authHeaders = new Set(
    Object.keys(credential?.headers ?? {}).map((n) => n.toLowerCase()),
  );
  const shownHeaders = Object.fromEntries(
    [...headers].map(([name, value]) => [
      name,
      authHeaders.has(name) || isSensitiveHeader(name) ? '•••' : value,
    ]),
  );
  const authNames = new Set(
    Object.keys(credential?.query ?? {}).map((n) => n.toLowerCase()),
  );
  let shownUrl = url;
  if (authNames.size > 0) {
    const queryAt = url.indexOf('?');
    if (queryAt !== -1) {
      const pairs = url
        .slice(queryAt + 1)
        .split('&')
        .map((pair) => {
          const rawKey = pair.split('=', 1)[0] ?? '';
          return authNames.has(decodeKey(rawKey).toLowerCase())
            ? `${rawKey}=•••`
            : pair;
        });
      shownUrl = `${url.slice(0, queryAt)}?${pairs.join('&')}`;
    }
  }
  return { method, url: shownUrl, headers: shownHeaders };
}
