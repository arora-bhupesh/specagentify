/**
 * OAuth2 wire protocol (S08): PKCE, the authorization URL, token requests and
 * responses. Pure: no I/O. Nothing here keeps text derived from a response
 * body except the curated, scrubbed error fields.
 */
import type { OAuthConfig } from '@specagentify/shared';
import { createHash, randomBytes } from 'node:crypto';

const base64url = (bytes: Buffer): string => bytes.toString('base64url');

/** RFC 7636: a 43-char verifier and its S256 challenge (S256 only). */
export function pkcePair(): { verifier: string; challenge: string } {
  const verifier = base64url(randomBytes(32));
  return { verifier, challenge: s256(verifier) };
}

export function s256(verifier: string): string {
  return base64url(createHash('sha256').update(verifier, 'ascii').digest());
}

/** 256-bit state; only its hash is stored. */
export function newState(): string {
  return base64url(randomBytes(32));
}

export function hashState(state: string): string {
  return createHash('sha256').update(state, 'utf8').digest('hex');
}

/**
 * Canonical form of the settings that bind a sign-in (see
 * OAUTH_CONNECTION_FIELDS). Stored with the request and compared verbatim: it
 * holds no secrets, so there is nothing to hash.
 */
export function configBinding(config: OAuthConfig): string {
  const binding = {
    tokenUrl: config.tokenUrl,
    authorizationUrl: config.authorizationUrl ?? null,
    clientId: config.clientId,
    scopes: config.scopes,
    audience: config.audience ?? null,
    extraParams: Object.fromEntries(
      Object.entries(config.extraParams).sort(([a], [b]) => a.localeCompare(b)),
    ),
  };
  return JSON.stringify(binding);
}

/** The provider sign-in URL. Every parameter we own is set, never appended. */
export function authorizationUrl(
  config: OAuthConfig,
  input: { state: string; challenge: string; redirectUri: string },
): string {
  if (!config.authorizationUrl) throw new Error('authorizationUrl missing');
  const url = new URL(config.authorizationUrl);
  for (const [key, value] of Object.entries(config.extraParams)) {
    url.searchParams.set(key, value);
  }
  if (config.audience) url.searchParams.set('audience', config.audience);
  url.searchParams.set('response_type', 'code');
  url.searchParams.set('client_id', config.clientId);
  url.searchParams.set('redirect_uri', input.redirectUri);
  if (config.scopes.length > 0) url.searchParams.set('scope', config.scopes.join(' '));
  url.searchParams.set('state', input.state);
  url.searchParams.set('code_challenge', input.challenge);
  url.searchParams.set('code_challenge_method', 'S256');
  return url.toString();
}

export type TokenGrant =
  | { type: 'client_credentials' }
  | { type: 'authorization_code'; code: string; verifier: string; redirectUri: string }
  | { type: 'refresh_token'; refreshToken: string };

/** RFC 6749 §2.3.1: client credentials are form-urlencoded inside Basic. */
const formEncode = (value: string): string =>
  encodeURIComponent(value).replace(/%20/g, '+');

export function tokenRequest(
  config: OAuthConfig,
  clientSecret: string | null,
  grant: TokenGrant,
): { headers: Record<string, string>; body: string } {
  const form = new URLSearchParams();
  for (const [key, value] of Object.entries(config.extraParams)) form.set(key, value);
  if (config.audience) form.set('audience', config.audience);
  form.set('grant_type', grant.type);
  switch (grant.type) {
    case 'client_credentials':
      if (config.scopes.length > 0) form.set('scope', config.scopes.join(' '));
      break;
    case 'authorization_code':
      form.set('code', grant.code);
      form.set('code_verifier', grant.verifier);
      form.set('redirect_uri', grant.redirectUri);
      break;
    case 'refresh_token':
      form.set('refresh_token', grant.refreshToken);
      break;
  }
  const headers: Record<string, string> = {
    'content-type': 'application/x-www-form-urlencoded',
    accept: 'application/json',
  };
  if (clientSecret !== null && config.tokenEndpointAuth === 'client_secret_basic') {
    const pair = `${formEncode(config.clientId)}:${formEncode(clientSecret)}`;
    headers.authorization = `Basic ${Buffer.from(pair, 'utf8').toString('base64')}`;
  } else {
    form.set('client_id', config.clientId);
    if (clientSecret !== null) form.set('client_secret', clientSecret);
  }
  return { headers, body: form.toString() };
}

export const MIN_EXPIRES_S = 30;
export const MAX_EXPIRES_S = 30 * 24 * 3600;
const DEFAULT_EXPIRES_S = 3600;
const MAX_TOKEN_LENGTH = 16 * 1024;
/** Visible ASCII only: becomes an HTTP header value. */
const TOKEN_CHARS = /^[\x21-\x7e]+$/;

export type TokenSet = {
  accessToken: string;
  tokenType: string | null;
  /** Seconds; null = the token doesn't expire. */
  expiresIn: number | null;
  refreshToken: string | null;
  scope: string | null;
};

export type TokenFailure = {
  /** definitive → reconnect needed; transient → retry later. */
  kind: 'definitive' | 'transient';
  /** Curated text for people (stored as lastError). */
  message: string;
  /** RFC 6749 `error` code, when the provider sent one. */
  error: string | null;
};

export type TokenOutcome =
  { ok: true; tokens: TokenSet } | { ok: false; failure: TokenFailure };

function parseJson(body: Buffer): unknown {
  try {
    return JSON.parse(body.toString('utf8'));
  } catch {
    // Never keep the SyntaxError: its message quotes the input.
    return undefined;
  }
}

function stringField(value: unknown): string | null {
  return typeof value === 'string' && value.length > 0 ? value : null;
}

function expiresInOf(value: unknown): number | null | 'invalid' {
  if (value === undefined || value === null) return null;
  const n = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  if (typeof n !== 'number' || !Number.isFinite(n) || n <= 0) return 'invalid';
  return Math.min(MAX_EXPIRES_S, Math.max(MIN_EXPIRES_S, Math.floor(n)));
}

/**
 * Interprets a token endpoint answer. `grant` decides the default when
 * `expires_in` is missing: a code-grant token without a refresh token is
 * taken as non-expiring (e.g. GitHub OAuth apps); otherwise one hour.
 */
export function parseTokenResponse(
  status: number,
  body: Buffer,
  grant: TokenGrant['type'],
  scrub: readonly string[],
): TokenOutcome {
  const json = parseJson(body);
  if (status < 200 || status >= 300) {
    return { ok: false, failure: classifyError(status, json, scrub) };
  }
  const invalid = (message: string): TokenOutcome => ({
    ok: false,
    failure: { kind: 'transient', message, error: null },
  });
  if (!json || typeof json !== 'object' || Array.isArray(json)) {
    return invalid('The token endpoint didn’t return JSON');
  }
  const record = json as Record<string, unknown>;
  const accessToken = stringField(record.access_token);
  if (
    !accessToken ||
    accessToken.length > MAX_TOKEN_LENGTH ||
    !TOKEN_CHARS.test(accessToken)
  ) {
    return invalid('The token endpoint returned no usable access token');
  }
  const refreshToken = stringField(record.refresh_token);
  if (
    refreshToken &&
    (refreshToken.length > MAX_TOKEN_LENGTH || !TOKEN_CHARS.test(refreshToken))
  ) {
    return invalid('The token endpoint returned an unusable refresh token');
  }
  const expires = expiresInOf(record.expires_in);
  if (expires === 'invalid')
    return invalid('The token endpoint returned an invalid expiry');
  const expiresIn =
    expires ??
    (grant === 'authorization_code' && !refreshToken ? null : DEFAULT_EXPIRES_S);
  const tokenType = stringField(record.token_type);
  const scope = stringField(record.scope);
  return {
    ok: true,
    tokens: {
      accessToken,
      tokenType:
        tokenType && /^[A-Za-z0-9_.-]{1,40}$/.test(tokenType) ? tokenType : null,
      expiresIn,
      refreshToken,
      scope: scope ? clean(scope, 500) : null,
    },
  };
}

/** Printable ASCII only, capped; scrubs the given secrets. */
export function clean(
  text: string,
  max: number,
  scrub: readonly string[] = [],
): string {
  let out = [...text]
    .filter((c) => {
      const code = c.charCodeAt(0);
      return code >= 0x20 && code <= 0x7e;
    })
    .join('');
  for (const secret of scrub) {
    if (secret.length >= 4) out = out.split(secret).join('••••');
  }
  return out.length > max ? `${out.slice(0, max)}…` : out;
}

function classifyError(
  status: number,
  json: unknown,
  scrub: readonly string[],
): TokenFailure {
  const record =
    json && typeof json === 'object' && !Array.isArray(json)
      ? (json as Record<string, unknown>)
      : {};
  const rawError = stringField(record.error);
  const error =
    rawError && /^[\x20\x21\x23-\x5b\x5d-\x7e]{1,64}$/.test(rawError) ? rawError : null;
  const rawDescription = stringField(record.error_description);
  const description = rawDescription ? clean(rawDescription, 200, scrub) : null;
  const message = providerError(error, description, status);
  if (status >= 500 || status === 408 || status === 429) {
    return { kind: 'transient', message, error };
  }
  // Any other 4xx: the provider refused this client or grant; retrying won't help.
  if (status >= 400) return { kind: 'definitive', message, error };
  // 1xx/3xx: redirects aren't followed for token requests.
  return {
    kind: 'definitive',
    message: `The token endpoint answered HTTP ${status}`,
    error,
  };
}

/** "invalid_grant: Token expired (HTTP 400)" */
export function providerError(
  error: string | null,
  description: string | null,
  status?: number,
): string {
  const parts =
    [error, description].filter(Boolean).join(': ') || 'The token endpoint refused';
  return status ? `${parts} (HTTP ${status})` : parts;
}
