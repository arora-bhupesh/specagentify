# S10: agent API keys (hashed, scoped, revocable)

Story: `.claude/plans/stories/s10-agent-api-keys.md`. Fixes legacy W2 (raw key
stored), W4 (scopes stored but never enforced) and W19. Unblocks S11, the MCP
server, which uses these keys.

## Context

AI agents call the MCP server with an API key. Keys must reach only the
projects (and environments) they were given, expire, be revocable with
immediate effect, and never be recoverable from our database.

## Decisions (deviations marked ✱)

1. **Format.** `sa_<live|test>_<publicId>_<secret>_<check>`:
   - `publicId`: 12 base62 characters (unique, safe to show and log);
   - `secret`: 32 random bytes as base64url (43 characters, alphabet without
     `_`);
   - `check`: 6 base36 characters of CRC32 over everything before it, so a
     typo is rejected without a database lookup;
   - `live` in production, `test` otherwise.

   Only `publicId` is shown afterwards (`sa_live_<publicId>_…`). ✱ No
   `last4`: the public id identifies the key.

2. **Storage.**
   - `secretHash = HMAC-SHA256(pepper[pepperVersion], secret)`, hex, compared
     in constant time;
   - `pepperVersion` is stored per key;
   - env `API_KEY_PEPPERS` (a JSON map `version → base64 ≥ 32 bytes`) and
     `API_KEY_ACTIVE_PEPPER`, required in production;
   - outside production a fixed dev pepper is used when none is set.

   The database holds no usable key material.

3. **Scope.** At least one project (same workspace), each with an optional
   environment, which must belong to that project.
   - Capabilities: `mcp:tools:list`, `mcp:tools:call:read`,
     `mcp:tools:call:write`. New keys default to list + read.
   - Optional IP allowlist: ≤ 20 CIDRs, checked with `node:net` `BlockList`.
   - The principal carries `toolsetIds: []` for S20.
4. **Expiry.** Mandatory for everyone except Owners: default 90 days, maximum 365. "Never" (`null`) is allowed only for Owners and the UI warns about it.
5. **Lifecycle.**
   - Revoke sets `revokedAt` and takes effect on the very next request (no
     cache). Delete is a hard delete.
   - Rotate creates a successor with the same scope. The old key's
     `expiresAt` becomes `min(current, now + 24 h)` and `rotatedToId` is set.
     Both keys are audited.
6. **Authentication (`ApiKeyAuthService.authenticate(bearer, ip)`).** The
   steps, in order:
   1. parse and verify the checksum;
   2. look up by `publicId`;
   3. HMAC compare;
   4. check revoked, expired and IP;
   5. return `ApiKeyPrincipal { kind: 'apiKey', keyId, workspaceId, projects: [{projectId, environmentId}], capabilities, toolsetIds }`.

   Error codes are distinct for logs (`API_KEY_INVALID`, `API_KEY_REVOKED`,
   `API_KEY_EXPIRED`, `API_KEY_IP_DENIED`); callers get a 401 with a generic
   message.
   - `lastUsedAt` and `lastUsedIp` are a conditional fire-and-forget update,
     at most once per minute
     (`updateMany … WHERE lastUsedAt IS NULL OR < now-60s`).
   - Throttling unknown keys is the existing rate limiter's job; S11 adds
     per-key limits.

7. **Guard.** `ApiKeyGuard` + `@CurrentApiKey()`.
   - S10 ships one guarded route, `GET /api/agent/whoami`. It is `@Public()`
     for the user-session guard and protected by `ApiKeyGuard`.
   - It lets agents and humans check a key ("Test this key" with curl).
   - The route inventory lists it as `api-key`; the inventory helper learns
     that access kind.
8. **Permissions.**
   - Routes need `apikeys:manage:own` (Editor and up).
   - The service limits Editors to keys they created. `apikeys:manage`
     (Owner/Admin) sees and manages every key.
   - Viewers have no access.
   - Audit: `apikey.created`, `apikey.updated`, `apikey.rotated`,
     `apikey.revoked`, `apikey.deleted` (names/ids only).
9. **Deferred.** ✱
   - The per-key rate-limit override → S11 (where limits are enforced).
   - The usage sparkline → S12.
   - Expiry notifications → S21.

## API (`apps/api/src/api-keys/`)

| Route                       | Access                                                                               |
| --------------------------- | ------------------------------------------------------------------------------------ |
| `GET /api-keys`             | `apikeys:manage:own` (own keys unless `apikeys:manage`)                              |
| `POST /api-keys`            | `apikeys:manage:own`; returns the full key once (`Cache-Control: no-store`)          |
| `PATCH /api-keys/:id`       | `apikeys:manage:own`; name, projects, capabilities, expiry, IP allowlist (`version`) |
| `POST /api-keys/:id/rotate` | `apikeys:manage:own`; returns the successor's full key once                          |
| `POST /api-keys/:id/revoke` | `apikeys:manage:own`                                                                 |
| `DELETE /api-keys/:id`      | `apikeys:manage:own`                                                                 |
| `GET /agent/whoami`         | API key                                                                              |

## Data

- `ApiKey`:
  - `id`, `workspaceId`, `createdById`, `name`, `publicId @unique`,
    `secretHash`, `pepperVersion`;
  - `capabilities String[]`, `ipAllowlist String[]`;
  - `expiresAt?`, `revokedAt?`, `rotatedToId?`;
  - `lastUsedAt?`, `lastUsedIp?`;
  - `version`, `createdAt`.
- `ApiKeyProject`: `(apiKeyId, projectId)` PK, `workspaceId`,
  `environmentId?`. Composite FKs keep the project and environment in the
  workspace/project; cascade on delete.
- Both are tenant models.

## Web (`apps/web/src/features/api-keys/`)

- Replaces the "API keys" coming-soon page.
- A table: name, key id, projects, what it can do, last used, expires,
  status.
- A create/edit dialog:
  - name;
  - project checkboxes with an optional environment each;
  - capability toggles with a read-only default;
  - expiry presets (30, 90, 365 days, Never for owners);
  - IP allowlist.
- A show-once dialog with copy and an "I saved it" confirmation.
- Rotate, revoke and delete behind confirmation.
- A "what can this key do?" summary.

## Tests

- **Unit:**
  - format round trip and checksum;
  - malformed keys rejected without a lookup;
  - HMAC with versions;
  - IP allowlist;
  - expiry rules.
- **Integration:**
  - create returns the key once and list never does;
  - whoami accepts a valid key and rejects revoked, expired, malformed,
    wrong-secret and wrong-IP keys;
  - rotation grace period;
  - `lastUsed` throttling;
  - projects and environments must be in the workspace/project;
  - an Editor sees only their own keys and a Viewer gets 403;
  - no response besides create/rotate contains the secret;
  - route inventory and tenant isolation.
- **Web:** create flow + show-once, the capability summary, permission
  states, axe.

## Rev 2: review outcome (supersedes the sections above where they conflict)

### Key format and hashing

1. **Format.** `sa_<live|test>_<publicId:12 base62>_<secret:43 base62>_<check:6 base62>`.
   - The secret is base62 (≈ 256 bits), because base64url contains `_` and
     would break the split.
   - The check is the first 6 base62 characters of
     `sha256("sa-key-check:" + everything before it)`. CRC32 doesn't fit 6
     base36 characters.
   - Parsing uses one anchored regex with fixed lengths. `sa_test_` keys are
     refused in production.
2. **Pepper.**
   - Env `API_KEY_PEPPER` (base64 ≥ 32 bytes, required in production) plus
     `API_KEY_PEPPER_VERSION` (default 1).
   - The `pepperVersion` column is kept. A key whose version is unknown →
     `API_KEY_INVALID` plus an error log.
   - Multi-pepper rotation waits until it's needed ✱.
   - The HMAC is compared with `timingSafeEqual` on fixed-length buffers.
     The fast "unknown publicId" path is acceptable: `publicId` is public.

### Data, scoping and persistence

3. **Tenant guard.** `ApiKey` and `ApiKeyProject` stay _out of_
   `TENANT_MODELS`. Authentication must look keys up by `publicId` alone.
   The management service scopes every query by `workspaceId` by hand,
   covered by tenant-isolation tests.
4. **No key material in any table.** Create and rotate are **not**
   `@Idempotent`, because the record would store the full key. Both send
   `Cache-Control: no-store`. A test scans the idempotency and audit tables
   for `sa_`.
5. **IP allowlist** is deferred ✱. With `TRUST_PROXY` unpinned it is either
   spoofable or always denies.
6. **Audit metadata.**
   - Target `{type:'api_key', id}`.
   - Metadata keys `name`, `publicId`, `successorId`. Keys matching
     `api[-_]?key` and values like `sa_…` are rejected by the audit guard.
   - Key names can't contain `sa_live_`, `sa_test_` or `Bearer `.
7. **Environment FK.** Composite `(environmentId, projectId)` →
   `ProjectEnvironment(id, projectId)`, written in the migration as raw SQL
   `ON DELETE SET NULL ("environmentId")` (Postgres 15+).
   `(projectId, workspaceId)` → `Project` cascades.
8. **`lastUsed`.** `void update.catch(log)` so a failure is never an
   unhandled rejection. The service exposes `flushPending()` so tests can
   await it.

### Routes, principal and access

9. **`@ApiKeyAuth()`.** One decorator sets `RouteAccess { kind: 'apiKey' }`
   and applies `ApiKeyGuard`. `SupabaseAuthGuard` and `AuthzGuard` skip that
   kind, the throttler still runs, and the inventory prints `api-key`. No
   `@Public()` on key routes.
10. **Principal.**
    - The `Principal` union gains
      `ApiKeyPrincipal { kind:'apiKey', keyId, publicId, workspaceId, createdById, projects:[{projectId, environmentId}], capabilities, toolsetIds }`
      ✱ (the story's `projectIds` / `envByProject` become this shape; S11
      codes against it).
    - `principalActor` gains an `apiKey` case (`actorType 'apiKey'`).
11. **Liveness.** The guard denies when the workspace or every scoped project
    is deleted; soft-deleted projects drop out of `projects`. Keys of a
    member who loses access: when a member is removed (S18), their keys are
    revoked. In S10 the guard also checks the creator is still a member with
    `apikeys:manage:own`, so a demoted or removed creator's keys stop
    working.
12. **Rotate.**
    - 409 for a key that is revoked, expired or already rotated.
    - A conditional `updateMany WHERE "rotatedToId" IS NULL AND "revokedAt" IS NULL`
      in the transaction (no double rotation).
    - The successor's expiry follows the _actor's_ role.
13. **PATCH.**
    - Only Owners may set `expiresAt: null`. Any expiry is ≤ now + 365 days.
    - Renaming never forces an expiry.
    - Projects and environments are re-validated.
14. **Capabilities** are stored and validated; S11 enforces them.
