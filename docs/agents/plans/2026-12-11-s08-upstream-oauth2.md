# S08: Upstream OAuth2 credentials (plan, rev 2, approved)

Story: `.claude/plans/stories/s08-upstream-oauth2.md`. Must follow
`02-security-architecture.md` (secrets, egress, audit). Fixes legacy W13
(expired tokens silently not sent).
Branch: `feat/s08-upstream-oauth2` (from `main` at `c477606`).
Status: implemented 2026-12-11. Additions found while checking it in the
browser: sealing refuses with `ENCRYPTION_NOT_CONFIGURED` (400) instead of a
500 when the server has no encryption keys (sign-in and credential secrets),
and the project tab bar wraps instead of overflowing narrow windows.

> Rev 2 (review: correctness / security / edge cases). Main changes: single
> flight is a DB lease instead of a transaction held across the network call;
> every token write is conditional on that lease so disconnect / config change /
> workspace delete can't be undone by an in-flight refresh; a `tokenUrl` change
> needs the client secret again; `/oauth/complete` repeats the MFA rule; worker
> wiring; no `EgressContext` change and no new env var; PENDING is derived.

## Goal

A project whose upstream API uses OAuth2 can add an **OAuth2 credential**:

- **Client credentials:** machine to machine; tokens are fetched on demand and cached.
- **Authorization code + PKCE:** someone clicks Connect, signs in at the provider, and tokens are stored.

Tokens are refreshed before they expire. When a token can't be had, the agent
call fails with a clear "reconnect" error instead of going out without auth.

## What already exists (don't rebuild)

Verified against the code at `c477606`.

- **Profiles (S07):**
  - `UpstreamAuthProfile` with `type` (enum already has `OAUTH2`), `config` JSON, `secretSealed` (SecretBox, AAD `UpstreamAuthProfile:<id>:secret`), `secretHint`, `isActive`, a scope (`toolId`, `environmentId`), `version`.
  - One active profile per scope (partial unique index `UpstreamAuthProfile_one_active_per_scope … WHERE "isActive"`). It ignores whether a secret is set, so OAuth rows take part unchanged.
  - Shared schemas live in `packages/shared/src/upstream-auth/upstream-auth.schema.ts`. `creatableAuthTypes` excludes `OAUTH2`. `UpstreamAuthService.update`, `parseConfig` and `checkSecret` all special-case `OAUTH2` (refuse or skip). `create` always seals `body.secret`.
- **Resolution:**
  - `AuthResolver.choose` queries active rows with `secretSealed: { not: null }` (plus an `OR` on `toolId`). `pickProfile` keeps only `isActive && hasSecret`. `resolve` opens the secret and calls `credentialValues`. `describe` goes through the same `choose`.
  - It fails closed with `CREDENTIAL_UNAVAILABLE`, never falling back to a broader credential.
  - `ExecutionService.run` (line ~517) catches only `AppException('CREDENTIAL_UNAVAILABLE')`; anything else is a 500. `secrets[]` are scrubbed from output, the request echo and the activity record.
  - MCP (`mcp/call-result.mapper.ts`) renders `"CODE: message"`, then the **static** catalogue hint, then only known `details` keys (`issues`, `required`, `retryAfterMs`, `bodyPreview`).
- **Network:**
  - `SafeHttpClient.request({url, method, headers, body, egress, sensitiveHeaders, timeoutMs, maxResponseBytes, maxRedirects})` checks scheme, literal IPs, every DNS answer, and the `EgressPolicy` on every hop. `maxRedirects: 0` throws `TOO_MANY_REDIRECTS` on the first redirect. Spans carry method, host and status only.
  - `EgressContext.purpose` already documents `oauth.token`.
  - `ProjectEgressPolicy` returns early when `projectId` is absent (built-in rules only, as for `spec.fetch`). When it is set, only the project's environment hosts and extra hosts are allowed.
  - `OUTBOUND_ALLOW_PRIVATE` is refused in production. `allowHttp` is `NODE_ENV !== 'production'`.
- **Jobs:** `SchedulerService` (advisory-locked inline ticks via `track`/`asLeader`), `RetentionService`, and `SecretRotationService` (raw SQL, conditional on the old ciphertext). Raw SQL compares timestamps with `timezone('UTC', now())`.
  - **The worker app has no `NetModule`, `AuditModule` or `UpstreamAuthModule`** (`worker.module.ts`, `jobs-worker.module.ts`).
- **Audit:** `AuditService.record` (the actor defaults to the request principal; it rejects secret-looking string values). Typed `auditActions` and `securityEventActions` live in shared.
- **S18:** `WorkspacesService.remove` nulls `secretSealed`/`secretHint` and sets `isActive: false` on every profile. The export selects profile fields explicitly (no secrets).
- **Logging:** pino-http logs the path without the query and no bodies. The exception filter logs `err` (including `cause`) for every 5xx.
- **Web:** `features/upstream-auth/` (credentials page, credential dialog, api, tests); `<Can>`; `WorkspaceProvider.switchWorkspace`; `main.tsx` uses `StrictMode`; `ProtectedRoute` drops the query string when it redirects to `/login`.

## Named deviations from the story (please confirm)

1. **The redirect URI is the web app, and the callback is completed by an authenticated API call.**
   - The provider redirects to `${publicWebUrl()}/oauth/callback?code&state`. That page POSTs `{state, code}` or `{state, error}` to `POST /api/oauth/complete` with the user's session.
   - Why: the callback is then really bound to the user who started it (same `userId`, still a member with `credentials:write`, MFA rule applied), which a public `GET /api/oauth/callback` can't check. The browser holds the Supabase session in storage, not in a cookie. The code also stays out of API access logs and incoming-request spans, because it travels in a POST body.
   - The story's "friendly page, no token echoes" becomes this web page.
   - **No `OAUTH_REDIRECT_URL` / `WEB_APP_URL` env.** The URI is always `${publicWebUrl()}/oauth/callback`. `PUBLIC_WEB_URL` is already required and `https:` in production. An override could only point at a page that doesn't exist.
2. **Token requests don't widen the project's egress allowlist.**
   - A token request is sent with `egress: {purpose: 'oauth.token', workspaceId}` and **no `projectId`**. It gets the built-in rules (scheme, public addresses on every DNS answer) and `maxRedirects: 0`, so the only host it can reach is the configured `tokenUrl` host.
   - Tool calls do _not_ gain that host; the story asked to add it to the project allowlist (D17). No change to `EgressContext` or `ProjectEgressPolicy`: an `allowHosts` field there would let any future caller widen egress.
   - The authorization URL is only opened by the browser, so it needs `https:` (in production) but no egress rule.
3. **Proactive refresh is an inline scheduler tick** (every 5 min, advisory-locked), like S04 and S18 maintenance, not a queued `maintenance.oauth-refresh.v1` job.
4. **The S21 notification on ERROR is deferred** to S21, which needs this story. ERROR is visible on the credentials page and audited.
5. **Circuit breaker:** per-profile backoff stored with the token state after a transient token-endpoint failure. Calls in that window fail fast with `UPSTREAM_AUTH_UNAVAILABLE`.
6. **Single flight is a lease on the state row, not a transaction-scoped advisory lock.**
   - Why: holding `pg_advisory_xact_lock` inside a Prisma interactive transaction pins one pool connection per refreshing profile for up to the token timeout, plus one per waiter on other instances. Prisma's default pool is `2·CPUs+1`, so a few slow token endpoints would stall the whole API.
   - A Prisma transaction timeout also doesn't abort the in-flight HTTP request. A rotated refresh token received after the timeout can't be stored, and the connection is lost.
   - The lease (§3) holds no connection across the network call. The same lease id also makes wipes win over in-flight refreshes.
7. **`PENDING` is derived, not stored.** It is shown when the profile is not connected and an unexpired, unconsumed authorization request exists. A stored PENDING would stick forever after an abandoned sign-in. The DB enum is `DISCONNECTED | CONNECTED | ERROR`; the shared view status adds `PENDING`.

## Decisions

### 1. Data model (migration `20261218000000_s08_oauth`)

```prisma
enum OAuthStatus { DISCONNECTED CONNECTED ERROR }   // view adds derived PENDING

/// Token state of an OAUTH2 profile, created with the profile. Tokens sealed
/// with SecretBox (AAD `UpstreamOAuthState:<profileId>:access|refresh`).
model UpstreamOAuthState {
  profileId          String      @id @db.Uuid   // FK (profileId, workspaceId) → UpstreamAuthProfile(id, workspaceId), cascade
  workspaceId        String      @db.Uuid
  status             OAuthStatus @default(DISCONNECTED)
  accessTokenSealed  String?
  refreshTokenSealed String?
  tokenType          String?
  expiresAt          DateTime?   // null = provider gave no expiry (§3)
  scopeGranted       String?
  lastError          String?     // curated, ≤ 300 chars, never a token
  failures           Int         @default(0)    // consecutive transient failures
  retryAfter         DateTime?   // backoff after a transient failure
  leaseId            String?     @db.Uuid       // single flight (§3)
  leaseUntil         DateTime?
  connectedById      String?     @db.Uuid
  connectedAt        DateTime?
  lastRefreshedAt    DateTime?
  updatedAt          DateTime    @updatedAt
  @@index([workspaceId])
  @@index([status, expiresAt])
}

/// Short-lived PKCE request. Only the SHA-256 of `state` is stored.
model OAuthAuthorizationRequest {
  id                 String    @id @db.Uuid
  stateHash          String    @unique
  workspaceId        String    @db.Uuid
  profileId          String    @db.Uuid   // FK (profileId, workspaceId) cascade
  userId             String    @db.Uuid
  codeVerifierSealed String               // AAD `OAuthAuthorizationRequest:<id>:verifier`
  configHash         String               // config at start; a change voids the request
  expiresAt          DateTime             // now + 10 min
  consumedAt         DateTime?
  createdAt          DateTime  @default(now())
  @@index([profileId])
  @@index([workspaceId])
}
```

- Add `@@unique([id, workspaceId])` to `UpstreamAuthProfile` for the composite FKs. This keeps both tables' `workspaceId` equal to the profile's, as `Project` does.
- Both models go into `TENANT_MODELS`. Cross-tenant jobs use raw SQL.
- There is no `OAuthGrant` enum: the grant lives in `config.grant` (immutable after create, like `type`). `projectId` was dropped from the request because it comes from the profile.
- Lookup by `stateHash` (the callback doesn't know the workspace) uses raw SQL, then a scoped query, as `InvitesService.findByToken` does.

### 2. Config and create/update (shared + `UpstreamAuthService`)

Fields of the `OAUTH2` config (strict):

| Field               | Rules                                                                                                                                                                                                                                                                                                                                                                              |
| ------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `grant`             | `client_credentials` or `authorization_code`                                                                                                                                                                                                                                                                                                                                       |
| `tokenUrl`          | `http:`/`https:` in shared; **the API refuses `http:` when `NODE_ENV=production`** (shared can't see the server mode). No credentials, no fragment, ≤ 2048 chars. Its query may not contain a reserved parameter (listed below).                                                                                                                                                   |
| `authorizationUrl`  | Required for `authorization_code`; same URL rules                                                                                                                                                                                                                                                                                                                                  |
| `clientId`          | 1–512 printable ASCII characters                                                                                                                                                                                                                                                                                                                                                   |
| `scopes`            | Array of RFC 6749 scope tokens (`[\x21\x23-\x5b\x5d-\x7e]+`), ≤ 50; joined with spaces                                                                                                                                                                                                                                                                                             |
| `audience`          | Optional, ≤ 512                                                                                                                                                                                                                                                                                                                                                                    |
| `extraParams`       | `Record<string, string>`, ≤ 10 entries, keys `[A-Za-z0-9_.-]`, values ≤ 512. It may not use the reserved parameters `grant_type`, `client_id`, `client_secret`, `code`, `code_verifier`, `code_challenge`, `code_challenge_method`, `redirect_uri`, `refresh_token`, `state`, `scope`, `response_type`, `audience`. Not secret: the dialog says so, and they appear in the export. |
| `tokenEndpointAuth` | `client_secret_post` or `client_secret_basic` (default basic)                                                                                                                                                                                                                                                                                                                      |
| `prefix`            | Default `Bearer`, same rule as S07                                                                                                                                                                                                                                                                                                                                                 |

`audience` and `extraParams` are sent on the authorization URL and on every token request.

The **secret** is the client secret:

- required for `client_credentials`;
- optional for `authorization_code` (a public client using PKCE only);
- `anySecret` rules (`secretSchemaFor('OAUTH2')` returns `anySecret`).

Create, update and the view:

- `authConfigSchemas` gains `OAUTH2`. `createAuthProfileSchema` gains the `OAUTH2` variant with `secret: z.string().optional()`, and the `superRefine` enforces the per-grant rule. `creatableAuthTypes` gains `OAUTH2`.
- **Create** seals the secret only when it is given (`secretSealed`/`secretHint` null otherwise; the `hint_needs_secret` CHECK holds). The `UpstreamOAuthState` row is created in the same transaction.
- **Update** allows config and secret edits for `OAUTH2`. The `CONFLICT` guard in `update` and the `OAUTH2` branches in `parseConfig`/`checkSecret` are removed.
  - `grant` can't change (`VALIDATION_FAILED`).
  - **Changing `tokenUrl` while a client secret is stored requires `secret` in the same request** (`VALIDATION_FAILED`, "Re-enter the client secret"). Otherwise someone with `credentials:write`, who can't read secrets, could point `tokenUrl` at their own server and receive the stored secret on the next fetch.
  - `secret: null` is refused for `client_credentials`.
  - Changing `tokenUrl`, `authorizationUrl`, `clientId`, `scopes`, `audience` or `extraParams` **wipes** the state (defined in §3) and resets to `DISCONNECTED`. Open authorization requests are voided by `configHash`.
  - Changing the secret wipes only the cached access token, and only for client credentials.
  - Audit metadata says `tokensCleared: true`.
- `authProfileSchema` gains `oauth: { grant, status (incl. derived PENDING), expiresAt, scopeGranted, lastError, lastRefreshedAt, connectedAt, retryAfter } | null`. It never contains tokens. `toAuthProfile` reads the state row via `include` plus an "open request exists" flag.

### 3. Token service (`apps/api/src/upstream-auth/oauth/`)

**Pure module `oauth-protocol.ts`:**

- `pkcePair()` gives a 43–128 char verifier and an S256 challenge (`base64url(sha256)`); S256 only.
- `newState()` (32 bytes base64url) and `hashState()`.
- `authorizationUrl(config, {state, challenge, redirectUri})`. It keeps the configured URL's existing query but **`set`s** (never appends) `response_type=code`, `client_id`, `redirect_uri`, `scope`, `state`, `code_challenge`, `code_challenge_method=S256`, `audience` and the extra params.
- `tokenRequest(config, secret, grant)` builds the form body and headers.
  - `client_secret_basic`: form-urlencode both parts per RFC 6749 §2.3.1.
  - `client_secret_post`: the secret goes in the body.
  - Public client (no secret): `client_id` goes in the body.
- `parseTokenResponse(status, body)`:
  - Requires JSON with an `access_token` string (≤ 16 KB) matching `^[\x21-\x7e]+$`. This prevents header injection when it becomes `Authorization`.
  - `expires_in` is a number or numeric string, clamped to [30 s, 30 days].
  - **If `expires_in` is missing:** an authorization-code token with no refresh token gets `expiresAt = null` (non-expiring, e.g. GitHub OAuth apps); otherwise the default is 1 h.
  - `refresh_token` and `scope` are optional.
  - A body that isn't JSON yields a fixed reason. **The `SyntaxError` text is never kept**, because it quotes the input and can carry a token.
- `parseTokenError` yields `{ error, description }`: `error` is limited to the RFC charset and ≤ 64 chars; the description is printable only, ≤ 200 chars, and scrubbed of the client secret, the code and the refresh token.
- Unit tests cover all of it, including RFC 7636 Appendix B test vectors.

**`OAuthTokenService`** (in a controller-free `OAuthCoreModule`, imported by `UpstreamAuthModule` and the worker, §5):

- `getAccessToken(profile, opts?: { minValidityMs?: number; force?: boolean })`:
  - **Freshness:** the cached token is used while `now < expiresAt − skew`, where `skew = max(minValidityMs, min(60 s, lifetime / 2))`. A token with `expiresAt = null` is always fresh.
  - **Sticky states:**
    - while `retryAfter > now`, fail fast with `UPSTREAM_AUTH_UNAVAILABLE` (`details.retryAfterMs`) without a request;
    - `ERROR` or `DISCONNECTED` without a usable path, fail with `UPSTREAM_AUTH_NOT_CONNECTED`.
    - Client credentials in `ERROR` stay failed until the credential is edited or Test succeeds (`force`). Without this, a bad client secret would hit the token endpoint and write an audit row on every tool call.
  - **Single flight, in process:** a `Map<profileId, Promise>` joined by every concurrent caller.
  - **Single flight, across instances (lease):**
    1. `UPDATE "UpstreamOAuthState" SET "leaseId" = $me, "leaseUntil" = now + 20 s WHERE "profileId" = $id AND "workspaceId" = $ws AND ("leaseUntil" IS NULL OR "leaseUntil" < now)` (UTC). With 1 row, this instance is the holder.
    2. The holder re-reads the row. If it is still stale (and not sticky), it makes **one** token request outside any transaction:
       - client credentials: fetch;
       - otherwise, with a refresh token: refresh;
       - otherwise: `UPSTREAM_AUTH_NOT_CONNECTED`.
    3. It writes the outcome in a short transaction (state update + audit) whose update is `WHERE "profileId" = $id AND "leaseId" = $me` and clears the lease.
       - With 0 rows, a wipe or connect happened meanwhile: the result is discarded and the caller gets `UPSTREAM_AUTH_NOT_CONNECTED`.
       - The transaction **commits before** the error is thrown. Never throw inside it, or the ERROR / backoff write rolls back.
    4. A non-holder uses the current access token if it hasn't actually expired (it is inside the skew window). Otherwise it re-reads every 250 ms for up to 12 s, until the lease clears, then re-evaluates once. If the lease is still held, the error is `UPSTREAM_AUTH_UNAVAILABLE` (no backoff written).
  - **Wipe** (disconnect, config change, workspace delete, definitive failure): null both tokens, `tokenType`, `expiresAt`, `scopeGranted`, `retryAfter`, `failures = 0`, **`leaseId = null`, `leaseUntil = null`**, and set the status. Connect (§4) also clears the lease. Clearing the lease is what makes an in-flight refresh's write match 0 rows.
  - Token timeout 10 s. The lease is 20 s; a stale lease simply expires.
- **Token request:** POST through `SafeHttpClient` with `maxRedirects: 0`, `maxResponseBytes` 64 KB, `Accept: application/json` and `egress: {purpose: 'oauth.token', workspaceId}` (deviation 2).
- **Refresh rotation:** a new `refresh_token` replaces the old one in the same update; otherwise the old one is kept.
- **Outcomes:**
  - **Success:** `CONNECTED`; `lastError`, `retryAfter` and `failures` are cleared; `lastRefreshedAt = now`.
  - **Definitive failure:**
    - Triggers:
      - HTTP 400/401 with `invalid_grant`, `invalid_client` or `unauthorized_client`;
      - any other 4xx except 408/429;
      - an outbound config error: `SCHEME_NOT_ALLOWED`, `BLOCKED_DESTINATION`, `INVALID_URL` or `TOO_MANY_REDIRECTS` ("The token endpoint redirected / isn't reachable from SpecAgentify").
    - Effect: wipe; status `ERROR` with a curated `lastError`; audit `credential.oauth_refresh_failed {grant, phase: 'refresh' | 'fetch', error}`; `UPSTREAM_AUTH_NOT_CONNECTED`.
  - **Transient failure** (5xx, 408, 429, network, timeout, non-JSON or invalid body):
    - `failures += 1`; `retryAfter = now + min(30 s · 2^(failures−1), 10 min) ± 20 %`;
    - curated `lastError`; status unchanged; `UPSTREAM_AUTH_UNAVAILABLE`.
  - **Leak hygiene:** no `AppException` thrown here carries a `cause` or message derived from the response body or a parse error. The exception filter logs `err` with its cause for 5xx, and `UPSTREAM_AUTH_UNAVAILABLE` is a 503.
  - Audit rows written by an automatic refresh use the system principal (`principal: system`), not the API key whose call triggered it.
- `secrets[]` includes the access token and the built `Authorization` value. The refresh token and client secret never leave the service.

**`AuthResolver` / `credentials.ts`:**

- `choose` where clause becomes `AND: [{ OR: toolId… }, { OR: [{ secretSealed: { not: null } }, { type: 'OAUTH2' }] }]`. The existing `OR` key can't be reused.
- `hasSecret` becomes `secretSealed !== null || type === 'OAUTH2'`. So an active OAuth profile is chosen whatever its connection state, and fails closed instead of falling back to a broader credential.
- `pickProfile`'s doc comment is updated. `describe` (tool detail) shows the OAuth profile through the same `choose`, which is the intended result.
- `resolve` calls `OAuthTokenService.getAccessToken` for OAUTH2 and builds `authorization: <prefix> <token>`. `AuthConfig` gains the `OAUTH2` variant.

**`ExecutionService`:**

- `UPSTREAM_AUTH_NOT_CONNECTED` and `UPSTREAM_AUTH_UNAVAILABLE` (new `executionErrorCodes`) are caught next to `CREDENTIAL_UNAVAILABLE` and become call failures.
- The catalogue hint is static. **The profile name goes in the message**, e.g. `The OAuth credential "<name>" needs to be reconnected`, with `details: { credential: <name>, retryAfterMs? }`.
- MCP then prints `UPSTREAM_AUTH_NOT_CONNECTED: The OAuth credential "x" needs to be reconnected` / `Hint: Ask a workspace member to reconnect it on the project's Credentials page.` Unavailable failures also print `Retry after N s.`
- Never `lastError`, URLs or tokens in MCP text.

### 4. Routes (`oauth.controller.ts`)

| Method | Path                                                        | Access              | Notes                                                                                                                                                                         |
| ------ | ----------------------------------------------------------- | ------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| POST   | `/projects/:slug/auth-profiles/:profileId/oauth/authorize`  | `credentials:write` | authorization_code only; returns `{ authorizationUrl, redirectUri, expiresAt }`                                                                                               |
| POST   | `/oauth/complete`                                           | authenticated       | `{ state, code }` or `{ state, error, errorDescription? }`; see below                                                                                                         |
| POST   | `/projects/:slug/auth-profiles/:profileId/oauth/test`       | `credentials:write` | `getAccessToken(…, {force: true})`. CC: fetch now. AC: refresh now if a refresh token exists, else `UPSTREAM_AUTH_NOT_CONNECTED`. Returns the profile view. Throttled 10/min. |
| POST   | `/projects/:slug/auth-profiles/:profileId/oauth/disconnect` | `credentials:write` | Wipe → `DISCONNECTED`, deletes open requests; audit `credential.oauth_disconnected`. Returns the view.                                                                        |
| GET    | `/oauth/redirect-uri`                                       | authenticated       | `{ redirectUri }`, so the dialog can show what to register at the provider                                                                                                    |

On the project routes, a profile that isn't `OAUTH2` (or a CC profile on `authorize`) gives `CONFLICT` ("Not an OAuth credential" / "Only sign-in credentials connect"). An unknown profile gives `NOT_FOUND`, as S07 does.

**Authorize** (throttled 20/min):

- Refuses inactive profiles.
- Creates a request: state, sealed verifier, `configHash`, 10 min expiry.
- Deletes this user's older unconsumed requests for the profile, and keeps at most 5 open requests per profile (the oldest are dropped).
- No status write. PENDING is derived (deviation 7), and a `CONNECTED` profile keeps working while it is re-authorised.

**Complete** (throttled 10/min):

1. Validate the body: state `^[A-Za-z0-9_-]{43}$`, code ≤ 2048 printable, error matching the RFC charset.
2. Find the request by `stateHash` (raw SQL, then a scoped read). Unknown, expired or consumed requests, and requests from a different user, all give `OAUTH_STATE_INVALID` (one error, no detail). **Nothing is consumed on these paths**, so a victim's state posted by someone else isn't burnt.
3. **Workspace access, same rules as `AuthzGuard`:**
   - `WorkspaceResolver.resolve(principal, user, request.workspaceId)` checks membership and that the workspace isn't deleted (failure → `OAUTH_STATE_INVALID`);
   - then the MFA rule (`requireMfa && !isDevBypass && aal !== 'aal2'` → `MFA_REQUIRED`);
   - then `can(role, 'credentials:write')` (failure → `OAUTH_STATE_INVALID`).
   - Extract the guard's MFA and permission check into one helper used by both, so the rules can't drift.
4. The profile must still exist and be active and OAUTH2, its project must not be deleted, and `configHash` must still match. Otherwise `OAUTH_STATE_INVALID`.
5. Consume with a conditional `updateMany(consumedAt IS NULL, expiresAt > now)` _before_ the network call, so the request is single use. With 0 rows: `OAUTH_STATE_INVALID`.
6. **With `error`:** if the profile is `CONNECTED`, leave it untouched (someone cancelled a re-authorisation). Otherwise set `ERROR` with the curated provider error. In both cases audit `credential.oauth_refresh_failed {phase: 'authorize', error}`, and return the error to the page.
7. **Otherwise** exchange the code with the verifier and the exact `redirect_uri` (no lease; the request itself is single use).
   - **On success:** store the sealed tokens; set `CONNECTED`, `connectedById` and `connectedAt`; clear `lastError`, `failures`, `retryAfter` and the lease. Audit `credential.oauth_connected {grant, scopeGranted}`.
   - **On failure:** if the profile was `CONNECTED`, keep its tokens and status and only report the error. Otherwise set `ERROR`. A transient failure gives `UPSTREAM_AUTH_UNAVAILABLE` without backoff.
8. Return `{ workspaceId, projectSlug, profileId, status }`. The web switches to that workspace before going back, because slugs are per workspace.

`redirect_uri` is `${publicWebUrl()}/oauth/callback`, compared and sent exactly (deviation 1).

### 5. Worker, scheduler, retention, rotation, workspace delete

- **Wiring:** `OAuthCoreModule` provides `OAuthTokenService` and `OAuthRefreshService` and has no controllers. `UpstreamAuthModule` and `JobsWorkerModule` import it. `WorkerModule` imports `NetModule` and `AuditModule` (both global; `AuditService` is not available in the worker today). The worker still serves only `/api/health/*`.
- **`OAuthRefreshService.refreshExpiring()`** runs on a 5 min `@Interval`, named `jobs.oauth-refresh`, under `track`.
  - It selects via raw SQL, ordered by `expiresAt`, limit 200:
    - state `CONNECTED`, a refresh token present, `expiresAt IS NOT NULL AND expiresAt < timezone('UTC', now()) + interval '10 min'`;
    - `retryAfter` null or past;
    - profile active, **project not deleted**, workspace not deleted.
  - Each row goes through `getAccessToken(row, {minValidityMs: 10 min})`. Without `minValidityMs`, a token with 8 min left counts as fresh and the job would do nothing.
  - It works sequentially with 0–2 s jitter between profiles and stops after 4 min; the next tick continues.
  - Client-credentials tokens aren't refreshed proactively; they are fetched on demand.
  - **`stop()` fix:** delete _all_ registered intervals and stop all named crons, including S18's `PURGE`, which `stop()` currently forgets.
- **Retention:** delete `OAuthAuthorizationRequest` rows with `expiresAt` older than 1 day (raw SQL, batched). `RetentionResult` gains `oauthRequests`.
- **Secret rotation:** also re-seal `UpstreamOAuthState` access and refresh tokens, each with its own AAD, in a raw `UPDATE` conditional on both old ciphertexts. This doesn't touch `updatedAt`, and a concurrent refresh wins. Verifiers live for 10 minutes and are skipped.
- **Workspace delete (S18):** in the same transaction, wipe every `UpstreamOAuthState` of the workspace (status `DISCONNECTED`, lease cleared) and delete its open authorization requests. Add `oauthDisconnected` to the audit metadata. Profiles are already deactivated there, so the refresh job and calls skip them.
- **Project trash:** nothing is wiped (a restore keeps working). The refresh job skips deleted projects and calls already refuse them.
- **Export:** unchanged. It never includes the state, and OAuth `config` (no secrets) is exported like other configs.

### 6. Errors and audit (shared)

New API errors in the catalogue:

| Code                          | Status | Message and hint                                                                                           |
| ----------------------------- | ------ | ---------------------------------------------------------------------------------------------------------- |
| `UPSTREAM_AUTH_NOT_CONNECTED` | 409    | "The OAuth credential isn't connected"; hint "Reconnect it on the project's Credentials page."             |
| `UPSTREAM_AUTH_UNAVAILABLE`   | 503    | "The OAuth token endpoint is unavailable"; hint "Try again shortly."                                       |
| `OAUTH_STATE_INVALID`         | 400    | "This sign-in link has expired or was already used"; hint "Start Connect again from the Credentials page." |

The first two are also `executionErrorCodes`, with catalogue entries written for agents (§3).

New audit actions: `credential.oauth_connected`, `credential.oauth_disconnected`, `credential.oauth_refresh_failed`.

- Metadata is `{name, grant, phase?, error?, scopeGranted?}`, where `error` is the RFC error code only. It passes `assertSafeAuditMetadata`.
- `oauth_connected` and `oauth_disconnected` are also added to `securityEventActions`.

### 7. Web (`features/upstream-auth/`)

- **Credential dialog:**
  - An "OAuth 2.0" type with a grant radio and the URL, client and scope fields. "Advanced" holds audience, extra params ("not secret"), token endpoint auth and prefix.
  - The client secret is optional for authorization code.
  - **When editing, a changed token URL requires the client secret** (mirrors §2).
  - For authorization code, a read-only **Redirect URI** box with Copy, fetched from `/oauth/redirect-uri`.
- **Credentials page:**
  - For OAuth rows, a status pill: Not connected, Waiting for sign-in, Connected · expires in…, Needs reconnect.
  - The last error appears as text.
  - Actions, inside `<Can permission="credentials:write">`:
    - **Connect / Reconnect** (authorization code): POST authorize, check that the returned URL's protocol is `https:` (or `http:` in dev), then `window.location.assign(authorizationUrl)`.
    - **Test**.
    - **Disconnect**, with a confirm.
- **New route `/oauth/callback`**, inside `ProtectedRoute` and the workspace root:
  1. Read `code`, `state` and `error` from the query, then clear them with `history.replaceState`.
  2. POST `/oauth/complete` **once**. A module-level set of handled states makes StrictMode's double effect (and a re-render after `replaceState`) not post twice, which would show "invalid" over a success.
  3. On success, `switchWorkspace(workspaceId)`, then navigate to `/projects/:slug/credentials` with a toast ("Connected", or the curated error).
  - With a missing or invalid state, show a short message and a link to Projects.
  - Under `VITE_DISABLE_AUTH` it works the same, since the dev user is authenticated.
  - Note: if the session expired during sign-in, `ProtectedRoute` drops the query on the way to `/login`. The user simply connects again.
- **Activity:** `error-fix.ts` links `UPSTREAM_AUTH_NOT_CONNECTED` and `UPSTREAM_AUTH_UNAVAILABLE` to the project's credentials.
- Vitest covers:
  - the dialog: OAuth fields, validation, the redirect URI shown, and the secret required on a token URL change;
  - pills and actions per status, with viewers disabled;
  - the callback page: success with a workspace switch, error, missing params, and a single POST under StrictMode;
  - axe.

### 8. Tests

**Unit:**

- `oauth-protocol.spec.ts`: PKCE vectors, URL building (`set` overrides a configured `state`/`redirect_uri`), form encoding, response and error parsing, clamps, missing `expires_in`, a token with CR/LF refused, and a non-JSON body whose reason doesn't contain the body.
- `oauth-token.service.spec.ts`:
  - cache hit and skew (including a 30 s token);
  - in-process single flight (`Promise.all` gives 1 request);
  - **two service instances on one DB give 1 request** (the lease);
  - a non-holder uses a still-valid token;
  - rotation;
  - definitive vs transient, backoff fast-fail, sticky CC `ERROR`;
  - **a wipe during an in-flight refresh** (the result is discarded and the state stays `DISCONNECTED`);
  - an ERROR write that commits even though the call throws.
- The shared config schema tests: reserved params, per-grant secret.
- The resolver choosing an unconnected OAuth profile and failing closed, with no fallback to a project-level BEARER.

**Integration**, against the fake server `apps/api/test/fakes/oauth-server.ts`. It is a local HTTP server on 127.0.0.1 that records requests, is scriptable per test, and acts as an authorization endpoint that redirects with a code. Tests set `OUTBOUND_ALLOW_PRIVATE=true` as `execution.int-spec.ts` does.

- **Client credentials:** the token is cached across 2 calls; on expiry a new one is fetched; basic and post auth; `invalid_client` gives ERROR and later calls make no request until Test.
- **Code flow:**
  - authorize returns a URL with S256 and state;
  - complete with the code connects, and the verifier matches the challenge at the fake;
  - reusing the state gives `OAUTH_STATE_INVALID`;
  - an expired state is invalid;
  - another user's state is invalid and **not consumed** (the owner can still complete it);
  - a config change voids the state;
  - a member removed after authorize is refused;
  - an MFA-required workspace with an aal1 session gives `MFA_REQUIRED`;
  - a provider `error=access_denied` sets ERROR when disconnected and **leaves a CONNECTED profile connected**.
- **Update:** changing `tokenUrl` without a secret is refused; with one, the tokens are wiped.
- **Refresh and calls:**
  - an expired access token is refreshed transparently before the tool call, and the upstream sees the new token;
  - refresh rotation is stored;
  - a refresh `invalid_grant` gives ERROR, the MCP call returns `isError` with the reconnect hint and the profile name, and the audit row is written;
  - transient 503: the call fails `UPSTREAM_AUTH_UNAVAILABLE`, and the next call within the backoff makes no request.
- **Concurrency:** 5 concurrent tool calls with an expired token make 1 refresh request.
- **Egress:**
  - a token URL on `localhost` while the environment uses `127.0.0.1` (so outside the allowlist) still works, but a tool call to `localhost` is denied;
  - a token endpoint redirect is not followed and gives ERROR.
- **Storage and leaks:**
  - tokens are stored only sealed (the raw DB has no token substring);
  - profile views never contain tokens;
  - the workspace export contains no token;
  - **a Logger spy, as in `execution.int-spec.ts`, sees no token, refresh token, code or client secret, and neither do activity rows nor audit rows**.
- **Scheduler and lifecycle:**
  - `refreshExpiring` refreshes a token with 8 min left;
  - disconnect wipes the tokens;
  - workspace delete wipes the state and deletes requests;
  - rotation re-seals the tokens.
- **Inventory and isolation:**
  - the route inventory table gains the 5 routes;
  - tenant-isolation registry cases for the 3 project routes (another workspace's profile id gives 404);
  - the `/oauth/complete` victim-state case above.

## Acceptance criteria → proof

| Criterion                                                                                 | Test                                                                                                    |
| ----------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------- |
| An expired token is refreshed before the upstream call                                    | integration "refreshed transparently" + scheduler `refreshExpiring`                                     |
| A failed refresh gives MCP `isError` with reconnect guidance, and the profile shows ERROR | integration `invalid_grant` + web pill test                                                             |
| State is single use and expires in 10 min                                                 | integration reuse and expiry                                                                            |
| Tokens are only ever stored sealed                                                        | integration raw-DB check + leak check                                                                   |
| PKCE S256 only; state bound to user, workspace and profile                                | unit vectors + integration "other user", "member removed" and "config change"                           |
| Exact `redirect_uri`                                                                      | the fake asserts the `redirect_uri` equals `${PUBLIC_WEB_URL}/oauth/callback` on authorize and exchange |
| Rotation honoured                                                                         | integration rotation                                                                                    |
| Audit connected, disconnected and refresh_failed                                          | integration audit assertions                                                                            |
| Single flight                                                                             | unit `Promise.all` + two-instance lease + integration concurrency                                       |
| Circuit breaker, jittered refresh                                                         | unit backoff + integration transient 503                                                                |

## Docs

- `.agents/STRUCTURE.md` (OAuth section);
- `.agents/repos/api/SETUP.md` (setting up a provider, the redirect URI being `PUBLIC_WEB_URL/oauth/callback`, the fake server);
- `docs/security/threat-model.md`:
  - TM-42: the `/oauth/complete` entry point;
  - token URL egress to any public host by `credentials:write` users, with the secret re-entry rule;
  - the code in the web server's access log (single use, PKCE-bound);
- `security-checklist.md` (SEC-DATA row for sealed tokens, SEC-NET row for token egress);
- no env changes.

## Out of scope

Device flow, mTLS, dynamic client registration, OIDC id_token validation, per-user (delegated) tokens, the S21 notification, and dropping a cached token when the upstream answers 401 (a revoked token is used until it expires or Test is run).

## Decisions on the review's open points (2026-12-11)

1. **Deviations 1–7 accepted.** The PR lists them.
2. **Dropping a cached token on an upstream 401 stays out of scope.** For a client-credentials credential it could hit the token endpoint on every failing call. Test or expiry recovers.
3. **Token URL on any public host:** documented in the threat model. The secret re-entry rule (§2) already prevents quiet exfiltration of a stored secret.
