# S07: upstream auth profiles (static credentials, encrypted)

Story: `.claude/plans/stories/s07-upstream-auth-profiles.md`. Fixes legacy W2
(plaintext secrets) and W3 (a PATCH wiped secrets that weren't sent). Builds
on S01's SecretBox, plus S02 and S06 (projects, environments, tools).

## Context

Tool calls (S09) need the upstream API's credentials. Users store them once
per project, optionally override them for one tool or one environment, and
must never see them again in full. This story stores, resolves and audits
credentials. Using them in calls is S09.

## Decisions (deviations marked ✱)

1. **Model** as in the story, plus `version` (optimistic concurrency, like
   every other editable resource). The id is generated before insert so the
   AAD can be `UpstreamAuthProfile:<id>:secret`. `secretSealed` holds the
   SecretBox output and `secretHint` its last 4 characters. Foreign keys:
   - `toolId` → `Tool`, `onDelete: Cascade` (a tool-specific credential goes
     with its tool);
   - `environmentId` → `ProjectEnvironment`, cascade;
   - `projectId`, workspace-scoped, cascade.

   Uniqueness: `(projectId, name)`.

2. **Types** (a discriminated union in shared; `type` is immutable after
   creation ✱):

   | Type      | Config                          | Secret       |
   | --------- | ------------------------------- | ------------ |
   | `HEADER`  | `{ headerName }`                | header value |
   | `API_KEY` | `{ in: header \| query, name }` | key          |
   | `BEARER`  | `{ prefix = "Bearer" }`         | token        |
   | `BASIC`   | `{ username }`                  | password     |

   `OAUTH2` stays in the enum but can't be created (S08).

3. **PATCH semantics** fix W3:
   - an omitted `secret` keeps the stored one;
   - `secret: null` clears it explicitly;
   - a string re-seals it.
   - `config` replaces the whole config, validated against the type.
   - Toggling `isActive` sends only that field and never touches
     `secretSealed` (a test asserts the bytes are unchanged).
4. **Injection safety.**
   - Header and param names must be RFC token characters.
   - Hop-by-hop and host headers are refused: host, content-length,
     transfer-encoding, connection, upgrade, te, trailer, expect, `proxy-*`.
   - Secrets and the prefix can't contain control characters (no CR/LF header
     injection).
   - A BASIC username can't contain `:`.
   - Caps: secret ≤ 8 KB, name ≤ 80.
5. **Resolution (`AuthResolver`).**
   - Pure `pickProfile(candidates, { toolId, environmentId })` applies the
     story's precedence: tool+env → tool → project+env → project.
   - Only active profiles with a secret are considered.
   - When several match at the same level, the newest `updatedAt` wins and
     the result says `ambiguous: true`.
   - `resolve()` opens the secret and returns
     `{ profile: {id, name, type}, headers, query }` for S09.
   - The debug endpoint returns only the profile identity, its level and the
     ambiguity flag.
6. **Permissions.** Read (list, resolve) needs `workspace:read` and never
   returns secrets. Every write needs `credentials:write` (Owner/Admin). ✱
   "Editors attach existing profiles" is deferred: attaching is a write.
7. **Validation.** A `toolId` or `environmentId` must belong to the same
   project and workspace, otherwise 404. Ids from another project are treated
   as missing.
8. **Audit.**
   - `credential.created`, `credential.updated` (field names only),
     `credential.deleted`;
   - `credential.activated` / `credential.deactivated`.
   - Metadata: type, scope and name. Never the secret.
9. **Key rotation** (SEC-DATA-03; the story names a job, run inline in the
   scheduler like retention ✱):
   - a daily `rotation` tick re-seals every profile whose key id isn't active;
   - selection is raw SQL; each update is workspace-scoped and conditional
     on the old ciphertext;
   - the worker imports `CryptoModule`.
10. **"Never returned".** One contract test creates profiles with
    distinctive secrets and checks no response from any route (auth
    profiles, tool detail, projects) contains them.
11. **Deferred.** ✱ "Test credentials" (needs S09), the `expiresAt` reminder
    (S21), and query-param redaction in call logs (S09/S12; existing log
    redaction already drops query strings).

## API (`apps/api/src/upstream-auth/`)

| Route                                                            | Permission          |
| ---------------------------------------------------------------- | ------------------- |
| `GET /projects/:slug/auth-profiles`                              | `workspace:read`    |
| `POST /projects/:slug/auth-profiles`                             | `credentials:write` |
| `PATCH /projects/:slug/auth-profiles/:profileId`                 | `credentials:write` |
| `DELETE /projects/:slug/auth-profiles/:profileId`                | `credentials:write` |
| `GET /projects/:slug/auth-profiles/resolve?toolId&environmentId` | `workspace:read`    |

- Shared: `packages/shared/src/upstream-auth/upstream-auth.schema.ts`
  (create union, update, response with `hasSecret`/`secretHint`, resolve
  response).
- The `AuthResolver` service is exported for S09.

## Web (`apps/web/src/features/upstream-auth/`)

- A project tab, **Credentials**:
  - a table with name, type, scope (project / tool / environment), active
    switch and hint;
  - a create/edit dialog with presets ("Bearer token", "API key in header",
    "API key in query", "Basic auth", "Custom header") and inline help;
  - the secret field reads "Replace secret" when editing, and empty means
    keep;
  - controls are disabled with a tooltip for non-admins.
- Tool Overview gains a line: "Calls use credentials _X_ (project-wide)", or
  a hint to add credentials.

## Tests

- **Unit:**
  - the precedence matrix (4 levels, inactive skipped, no-secret skipped,
    ambiguity);
  - shared union and update semantics;
  - header/secret injection rules.
- **Integration:**
  - create each type;
  - PATCH without a secret keeps it (W3);
  - `secret: null` clears it;
  - toggling active leaves `secretSealed` unchanged;
  - no plaintext in the DB column;
  - `resolve()` returns headers/query per type;
  - a tool/environment from another project → 404;
  - viewer/editor 403 on writes;
  - the secret never appears in responses;
  - rotation re-seals under a new key;
  - route inventory and tenant isolation for 5 routes.
- **Web:** the per-type form, replace-secret semantics, permission
  disabling, axe.

## Rev 2: review outcome (supersedes the sections above where they conflict)

### Correctness and security

1. **Fail closed.** If the chosen profile's secret can't be opened (unknown
   key id, decrypt failure), `resolve()` throws a typed
   `CREDENTIAL_UNAVAILABLE` (profile id + reason). It never falls back to a
   less specific profile. A matrix test covers this.
2. **No ambiguity by construction.** A partial unique index
   `UNIQUE NULLS NOT DISTINCT ("projectId","toolId","environmentId") WHERE "isActive"`
   (Postgres ≥ 15) allows at most one active profile per scope. That removes
   the tie-break, the `ambiguous` flag and the UI warning. A second active
   profile at the same scope returns 409 `CREDENTIAL_SCOPE_TAKEN`
   (P2002 → typed).
3. **Same-project rule in the DB.** Composite FKs
   `(toolId, projectId) → Tool(id, projectId)` and
   `(environmentId, projectId) → ProjectEnvironment(id, projectId)`, plus
   `@@unique([id, projectId])` on both targets. Cascade, never SetNull:
   a nulled environment would widen a prod-only key to every environment.
4. **Rotation** re-seals with raw SQL
   `UPDATE … SET "secretSealed"=new WHERE id AND "workspaceId" AND "secretSealed"=old`
   and never touches `updatedAt` or `version`.
   - It pages by `id > lastId`, selecting
     `split_part("secretSealed",'.',2) <> activeKid` (checked against the
     SecretBox format).
   - Failures are counted and the run continues.
   - It's skipped when there is no active key id.
5. **Character rules.**
   - Header-bound secrets and the prefix allow only printable ASCII
     `0x20–0x7E` plus tab, with no leading or trailing whitespace.
   - Query secrets can be any UTF-8, URL-encoded by S09.
   - BASIC = base64 of the UTF-8 `user:password`; the username has no `:` and
     no control characters.
   - Custom refine messages never interpolate input.
6. **Header denylist** (case-insensitive): host, content-length,
   transfer-encoding, connection, upgrade, te, trailer, expect, cookie,
   forwarded, traceparent, tracestate, x-request-id, user-agent, `proxy-*`,
   `x-forwarded-*`, `sec-*`.
7. **Credentials win over tool arguments.** `resolve()` returns lower-case
   header names and query params. S09 drops any tool argument with the same
   name and _sets_ (never appends) the credential. This is documented on the
   type.
8. **Responses.** 409 `details.current` uses the same redacting mapper. The
   contract test covers 200/400/404/409 bodies.
   - The hint comes from `SecretBoxService.hint()`.
   - PATCH loads the row and validates `config` with the stored type's
     schema.
   - Every write requires `version`, including the active toggle
     (`{ isActive, version }`).
9. **Audit** records `secret: set | cleared | unchanged`, never the value.
   Tool and environment deletes cascade to their profiles without a separate
   event; this is accepted and noted in the threat model.

### Simplification

10. The resolve debug endpoint is dropped. Instead, tool detail gains a
    `credential` field (`{ id, name, type, scope }` or null) computed by the
    same resolver logic without opening the secret. That's one route fewer.
