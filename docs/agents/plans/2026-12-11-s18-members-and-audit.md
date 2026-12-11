# S18: Team members, roles, account security and audit log UI (plan, rev 2, approved)

Story: `.claude/plans/stories/s18-members-roles-and-audit.md`. Must follow
`02-security-architecture.md` §2 (users, MFA), §3 (tenancy, RBAC) and §7 (audit).
Branch: `feat/s18-members-and-audit` (from `main` at `bd37cdb`).

## Goal

Let a company adopt SpecAgentify:

- create team workspaces;
- invite teammates by email with a role, and manage roles and membership;
- require MFA per workspace;
- see who did what in an audit log;
- export or delete a workspace.

Removing access must take effect on the next request.

## What already exists (don't rebuild)

- **RBAC:** `permissions.ts` already has `workspace:manage` (Owner), `members:manage`, `audit:read` (Owner, Admin) and the label helpers.
- **MFA setting:** `workspaceSettingsSchema.requireMfa` exists but isn't enforced. **It can't be written yet:** `updateWorkspaceSchema` is strict with only `{ version, name }`, and `WorkspacesService.update` only writes `name` (see §4).
- **Auth:** the `UserPrincipal` already carries `aal` (`aal1 | aal2 | null`), `amr`, `sessionId` and `isDevBypass` from the verified JWT. The dev bypass principal has `aal: null`; `DISABLE_AUTH` is refused in production by env validation.
- **Workspace resolution:**
  - `AuthzGuard` → `WorkspaceResolver.resolve()` gives a 404 for non-members and for soft-deleted workspaces. Without a header it falls back to `lastWorkspaceId`, then the personal workspace.
  - `WorkspaceMember` is keyed `[workspaceId, userId]`.
  - `Workspace` has `personalOwnerId` (unique), `deletedAt`, `settings` and `version`.
  - `WorkspacesService.listForUser` and `get` already skip deleted workspaces.
- **API keys:** `ApiKeyAuthService` already rejects a key whose creator is no longer a member, or whose role lacks `apikeys:manage:own` (`CREATOR_LOST_ACCESS`), and rejects keys of deleted workspaces. No caching.
- **Audit:** `AuditService.record(input, tx)`; `AuditEvent` has indexes `[workspaceId, createdAt]`, `[targetType, targetId]` and `[actorType, actorId, createdAt]`; `auditActions` is a typed list in shared. **`workspaceId` defaults to `RequestContext.workspaceId`, which is `null` on `@Authenticated` routes and in the worker.**
- **Jobs:** `defineJob` / `@JobHandler` / `OutboxService.enqueue(tx, …)`, a `notifications` queue, `SchedulerService` with advisory-locked daily crons, and `RetentionService` (raw-SQL batched deletes). `Operation.input` is returned by `GET /operations/:id` (`workspace:read`, so Viewers too) and kept for `OPERATIONS_RETENTION_DAYS` (90). The runner claims a `QUEUED` op and only checks `cancelRequested` at checkpoints.
- **Tenant guard:** `TENANT_MODELS` throws on any query without `where.workspaceId` (`ApiKey` is deliberately excluded because it is looked up by `publicId`).
- **CSV:** the streaming export pattern in `activity.controller.ts` and `activity-csv.ts` (formula-injection safe).
- **Encryption:** `SecretBoxService` + `secretAad(model, rowId, field)`, keyed by `SECRETS_ENCRYPTION_KEYS`, required in production, **empty in `env.example`** (dev).
- **Storage:** specs live in S3 under `workspaces/<workspaceId>/…`; nothing deletes them today.
- **Web:** `getSupabaseClient()` (null under `VITE_DISABLE_AUTH`), the workspace switcher, the workspace settings page, `<Can>`, `ConfirmDialog` and `DataTable`. CSP allows `img-src data:` (TOTP QR code).

## Decisions

### 1. Team workspaces

- `POST /api/workspaces` (`@Authenticated`) with `{ name }` creates a workspace (generated slug, `personalOwnerId` null) and an OWNER membership in one transaction. It is audited as `workspace.created` **with `workspaceId` passed explicitly** (no active workspace on this route).
- A user may own at most **20** team workspaces; the 21st gets 409 `LIMIT_REACHED`. (A concurrent create can overshoot by one; acceptable.)
- **Personal workspaces stay personal.** No invites, no member changes and no deletion; these return 409 `PERSONAL_WORKSPACE`. Besides avoiding the "someone joined my personal workspace" question, soft-deleting a personal workspace would brick the account: `ensurePersonalWorkspace` would keep returning the deleted id and `resolve()` would 404 forever.

### 2. Invitations (`WorkspaceInvite`, as in the story, plus `emailNormalized` and `tokenSealed`)

- **Token:** 32 random bytes, base64url. Its SHA-256 is stored (`tokenHash` unique). That is enough for a 256-bit random secret and needs no pepper.
- **Lifetime:** 7-day expiry, single use.
- **Create:** `POST /api/workspaces/:id/invites` with `{ email, role }` (`members:manage`, `@Throttle` 20/min). **Not `@Idempotent`**: the stored response would hold the token.
  - `email` (Zod email, ≤ 254) is trimmed and lowercased into `emailNormalized`; the display value is kept.
  - Only **Owners** may invite an `OWNER`; an Admin asking for one gets 403. (Rule `canInviteRole(actorRole, inviteRole)` in `member-rules.ts`.)
  - Already a member (compared on lower-cased `User.email`) gives 409 `ALREADY_MEMBER`.
  - An existing open invite for the same email is **replaced**: the old one is revoked and a new token issued. That is the "resend". A concurrent create hitting the partial unique index maps to 409 `CONFLICT`, not 500.
  - At most 100 pending invites per workspace, and at most **50 invites created per inviter per 24 h** across all workspaces (`LIMIT_REACHED`). The second cap stops the invite email being used as a spam relay (20 workspaces × revoke/re-issue is otherwise unbounded). Index `[invitedById, createdAt]`.
  - The response returns `inviteUrl` **once**, to show as "Copy invite link". It is safe to hand to the inviter, because acceptance needs the invited email.
  - The link is `${PUBLIC_WEB_URL}/invite#token=<token>`. The token sits in the **fragment**, so it never reaches server logs, proxies or `Referer`.
- **List and revoke:** `GET /api/workspaces/:id/invites` returns pending invites only (`members:manage`). `DELETE /api/workspaces/:id/invites/:inviteId` (`members:manage`) sets `revokedAt` and clears `tokenSealed`. Both are scoped by `workspaceId` (tenant guard).
- **Token resolution (tenant guard):** `WorkspaceInvite` is in `TENANT_MODELS`. Lookup and accept don't know the workspace yet, so they resolve the token with **one raw SQL select** (`SELECT "id", "workspaceId" FROM "WorkspaceInvite" WHERE "tokenHash" = $1`); every later query is scoped by that `workspaceId`. (Same reason `ApiKey` is special-cased, but this keeps the guard on the management routes, where IDOR matters.)
- **Accept, deviation 1:** `POST /api/invites/accept` with body `{ token }` (`@Authenticated`, `@Throttle` 10/min).
  - The story's `/api/invites/:token/accept` would put the token in the URL path, which request logs record.
  - The accept checks hash, not revoked, not accepted, not expired, and that the workspace still exists (not deleted). Failing any of these gives 404 `INVITE_INVALID`. The response is the same for every case.
  - The invited email must equal `principal.email` (normalized), otherwise 403 `INVITE_EMAIL_MISMATCH`, whose message shows the masked invited address (`j•••@acme.com`). The invite is not consumed.
  - **Single use, in the member-mutation transaction (§3 "Concurrency"):** lock the workspace row, then a conditional `updateMany` on `id, workspaceId, acceptedAt: null, revokedAt: null, expiresAt > now` setting `acceptedAt` and `tokenSealed = null`; count 0 means `INVITE_INVALID`. Then insert the membership; if the user is already a member, the existing role is kept (a stale invite never changes a role).
  - Audited as `invite.accepted` and `member.added`, with the user as actor and **`workspaceId` passed explicitly**.
- **Look up:** `POST /api/invites/lookup` with `{ token }` (`@Authenticated`, throttled) returns `{ workspaceName, role, invitedBy, emailMasked, emailMatches }`, so the accept page can say "Join Acme as Editor" before the user commits.
- **Email match depends on verified emails.** The check trusts the JWT `email`. It is only meaningful if Supabase requires email confirmation (sign-up and email change). Documented as a deployment requirement in `SETUP.md` and the threat model (TM-41).
- **Email delivery** (env-gated, through the outbox as the story asks):
  - `EMAIL_PROVIDER = console | resend | none`. Default: `console` outside production, `none` in production unless set.
  - `resend` needs `RESEND_API_KEY`, `EMAIL_FROM` **and** `SECRETS_ENCRYPTION_KEYS` (env validation). `console` needs nothing: it never sees the link.
  - When on, invite creation enqueues `notifications.email.v1` in the same transaction with input **`{ inviteId }` only** (no address, no token; `GET /operations/:id` shows input to Viewers). The operation `summary` is "Invite email" (no address).
    - With `resend`, the token is sealed onto the invite row: `tokenSealed = seal(token, secretAad('WorkspaceInvite', id, 'token'))`. It is cleared after a successful send, on accept and on revoke, so a reversible copy exists only until delivery. `tokenHash` stays the lookup key.
    - The handler loads the invite (scoped by the envelope's `workspaceId`), skips if it isn't pending or `tokenSealed` is null, unseals, sends, then clears `tokenSealed`. A retried or redelivered op therefore sends at most once after success.
    - The new `OperationType` is `EMAIL_DELIVERY`.
  - **Deviation 2:** Resend over plain `fetch` (fixed host `api.resend.com`, 10 s timeout, no SDK, not SafeHttpClient since the destination isn't user-controlled) plus a console adapter. SES is left for later behind the same `EmailSender` interface.
  - **Email content:** plain text (or HTML with every interpolated value escaped). Workspace and inviter names are user-controlled, so they are quoted ("You were invited to the workspace “…”") and length-capped; the only link is the invite URL.
  - The console adapter logs that an email was sent and to whom (masked), **never the link**. Dev copies the link from the UI.
  - If no provider is configured, the UI says the invite wasn't emailed and shows the link to copy.

### 3. Members

- `GET /api/workspaces/:id/members` (`workspace:read`): every member can see the team. Each entry has `{ userId, email, displayName, avatarUrl, role, joinedAt, you }`.
- `PATCH /api/workspaces/:id/members/:userId` with `{ role }` (`members:manage`). The rules are pure functions in `member-rules.ts`, unit tested as a table:
  - only an Owner may grant OWNER or change or remove an Owner;
  - Admins manage Admin, Editor and Viewer, including other Admins (matches the §3 RBAC matrix);
  - the **last Owner** can't be demoted or removed (409 `LAST_OWNER`);
  - the personal workspace owner can't be changed (`PERSONAL_WORKSPACE`).
- `DELETE /api/workspaces/:id/members/:userId`:
  - with `members:manage`, removes another member;
  - with `workspace:read`, a member may remove **themselves** ("Leave workspace"), unless they're the last Owner.
  - The route is declared `workspace:read`, and the service requires `members:manage` unless `userId` is the caller.
- **Ownership transfer (simplified in rev 2):** an Owner sets another member's role to `OWNER` with the same `PATCH` (multiple owners are allowed), then may demote themselves with a second `PATCH`; the last-owner rule allows it because there are now two. The web's "Make owner" row action is that `PATCH`, followed by an optional "Also make me an Admin" confirm. No separate endpoint or audit action; `member.role_changed` with `after: OWNER` records it.
- **Concurrency (rev 2).** Every membership mutation (role change, remove, leave, invite accept) runs in one transaction that:
  1. locks the workspace row (`SELECT 1 FROM "Workspace" WHERE "id" = $1 AND "deletedAt" IS NULL FOR UPDATE`; none → 404);
  2. **re-reads the actor's and the target's membership** inside the lock (the guard's role check happened before; the actor may have just been demoted or removed);
  3. evaluates `member-rules.ts` on those fresh rows, including the owner count;
  4. writes, revokes and audits.

  This serialises "two owners demote each other" and "admin removes the admin who is removing them", which would otherwise leave zero owners or let a just-removed admin finish an action.

- **Revoke on removal or demotion** (same transaction):
  - **API keys:** when a member is removed, or their new role lacks `apikeys:manage:own` (Viewer), every non-revoked API key they created in this workspace (rotated keys in their grace window included) gets `revokedAt = now`, with one `apikey.revoked` audit row per key (`reason: 'member_removed' | 'role_changed'`). The existing check already blocks these keys on the next request; revoking them for real stops them coming back after a re-promotion.
  - **Pending invites they created:** on removal, all of them; on a role change, every pending invite the new role could no longer create (`!canInviteRole(newRole, invite.role)`: all invites below Admin, OWNER invites below Owner). One `invite.revoked` row each (`reason: 'inviter_removed' | 'inviter_role_changed'`). Otherwise a removed Admin could invite an alternate address beforehand and accept it later.
  - If the removed user's `lastWorkspaceId` points here, it is cleared.
- **MCP OAuth grants (S19)** don't exist yet. Deferred; a `// TODO(S19): revoke OAuth grants` comment marks the revocation site in `members.service.ts` (no hook framework now).
- **Audit:** `member.added`, `member.role_changed` (before/after), `member.removed`, `member.left`; all with explicit `workspaceId`.

### 4. MFA enforcement (`requireMfa`)

- **In `AuthzGuard`,** right after membership resolution and **before** the permission check: if the workspace's `requireMfa` is true and `principal.aal !== 'aal2'`, respond 403 `MFA_REQUIRED` with hint "Set up or verify two-factor authentication to use this workspace". Because it sits after `resolve()`, it also covers the header-less fallback (`lastWorkspaceId`).
  - `WorkspaceResolver` returns `requireMfa` alongside the role (read in the same membership query: `workspace: { select: { deletedAt, settings } }`).
  - The setting is parsed with `workspaceSettingsSchema.safeParse`. **If it fails to parse, MFA is treated as required:** fail closed.
- **Exempt:**
  - `@Authenticated` routes (`/auth/me`, `GET /workspaces`, `POST /workspaces`, invite lookup/accept, security events), so the user can still switch workspaces, enrol and accept invites;
  - the dev bypass principal (`isDevBypass`, impossible in production);
  - API-key and MCP calls, because MFA is a human-session control. Keys are authorised by their creator's membership, not a session. Residual risk (threat model): keys created before `requireMfa` was turned on stay valid; an `aal1` member can't create new ones because key creation goes through the guard.
- **Writing the setting (rev 2):** `updateWorkspaceSchema` gains `settings: z.object({ requireMfa: z.boolean() }).strict().optional()`. `WorkspacesService.update` merges it into the stored settings (parsed with `workspaceSettingsSchema`) under the existing version check, and audits `workspace.updated` with `metadata: { fields: ['settings.requireMfa'], requireMfa: <new value> }`.
- **Turning it on safely:** `PATCH /workspaces/:id` with `settings.requireMfa: true` is refused with `MFA_REQUIRED` unless the caller's session is `aal2`, so an owner can't lock themselves out. (Turning it off already requires `aal2`, via the guard.)
- **Session:** `Session` gains `aal`, and each workspace already exposes `settings.requireMfa`. The web shows an MFA gate for such a workspace before making calls, and also reacts to an `MFA_REQUIRED` response from any call.

### 5. Account security page (`/account/security`)

- **MFA (TOTP)** through supabase-js on the client:
  - state from `mfa.getAuthenticatorAssuranceLevel()` + `mfa.listFactors()`;
  - **no verified factor:** `enroll({ factorType: 'totp' })` showing the QR code (as `<img src="data:…">`, never injected HTML) and the secret, then `challenge` + `verify`;
  - **verified factor but `aal1` session (rev 2):** "Verify with your authenticator app" (`challenge` + `verify` on the existing factor). Supabase doesn't force this at password sign-in, so without it an enrolled user would be stuck behind the gate;
  - after verify, the session is `aal2` (supabase-js updates it; call `refreshSession` if not), then refetch `/auth/me`.
  - `unenroll` requires an `aal2` session (Supabase enforces this) and shows a confirm.
  - The page explains that workspaces requiring MFA will block you after you remove it.
- **Sign out other sessions:** `auth.signOut({ scope: 'others' })`. The copy says other devices are signed out when their current access (up to 1 hour) expires, because access tokens are verified statelessly.
- **Recent account activity:** `GET /api/auth/security-events` (`@Authenticated`) returns the caller's own audit rows (`actorType: 'user', actorId: me`) for an allowlist of security actions, across their workspaces, last 50, with only `{ action, createdAt, ip, userAgent, workspaceName }` (no metadata). Sign-in events need the Supabase webhook (later, per §7) and aren't shown.
- Under `VITE_DISABLE_AUTH`, the MFA and session sections show "Not available with authentication disabled".

### 6. Audit log viewer

- `GET /api/workspaces/:id/audit` (`audit:read`) with query `actorId?` (≤ 200 chars), `action?` (one of `auditActions`), `targetType?`, `targetId?`, `from?`, `to?`, `cursor?`, `limit ≤ 100`.
  - Keyset pagination on `(createdAt desc, id desc)` using `keysetArgs` / `toPage`, always filtered by the route's `workspaceId` (`AuditEvent` is not in `TENANT_MODELS`, so the service owns this).
  - Each item carries the actor resolved to `{ type, id, label }`: a user's email, an API key's name, or the system name. These are looked up in batch and **scoped to the workspace** (keys by `workspaceId`; users by id from the page's own rows only).
- `GET /api/workspaces/:id/audit/export` (`audit:read`, `@Throttle` 5/min) streams CSV with the same filters, capped at 50,000 rows, using the activity CSV helper (formula-injection safe). It is audited as `audit.exported`.
- The web renders metadata as text (JSON in a `<pre>`), never as HTML.
- **No update or delete API** (append-only, §7).

### 7. Data lifecycle

- **Export, deviation 3:** `POST /api/workspaces/:id/export` (`workspace:manage`, `@Throttle` 3/min) responds with a **synchronous, streamed JSON download**, not a queued job.
  - A job would have to store a file of customer data somewhere, with its own retention and access control.
  - Written **project by project** (one project's tools in memory at a time); trashed projects are excluded.
  - Every exported object is built from an **explicit `select` allowlist** (never a spread row), so a future column can't leak.
  - Contents: the workspace's name and settings; then per project: settings, environments (name, base URL, extra hosts), tools (`base`, `enrichment`, `overrides`, `enabled`, manual definitions), toolsets, policies and hooks.
  - Auth profiles are included as `{ name, type, config }`, **never** `secretSealed` or `secretHint`.
  - API keys, members, invites, activity, operations and audit are **excluded**.
  - Test (rev 2): the output contains no `secretSealed` / `secretHint` / `secretHash` / `tokenHash` keys, no string matching `SENSITIVE_VALUE` (which includes SecretBox ciphertext), and none of the seeded secret plaintexts. (The rev 1 "no key matches `SENSITIVE_KEY`" check would fail on legitimate tool schemas with parameters named `token` or `password`.)
  - Audited as `workspace.exported`.
- **Delete:** `DELETE /api/workspaces/:id` with `{ confirmName }` (`workspace:manage`). `confirmName` must equal the current name: type-to-confirm, checked server-side.
  - Personal workspaces are refused with `PERSONAL_WORKSPACE`.
  - In one transaction (holding the workspace row lock from §3):
    - `deletedAt = now`;
    - every API key gets `revokedAt`;
    - every auth profile gets `secretSealed = null`, `secretHint = null`, `isActive = false` (credentials are destroyed immediately; there is no restore);
    - pending invites get `revokedAt` and `tokenSealed = null`;
    - operations: `QUEUED` → `CANCELLED` (terminal, so the runner skips them), `RUNNING` → `cancelRequested` (same transitions as `OperationsService.cancel`).
  - Audited as `workspace.deleted`.
  - Already covered elsewhere: the resolver, `listForUser`, `get` and API-key auth all treat deleted workspaces as gone.
- **Purge:** a daily cron `jobs.workspace-purge` (advisory-locked like retention) handles workspaces with `deletedAt < now − 30 days`, one at a time:
  1. deletes the workspace's objects in S3 (new `StorageService.deletePrefix('workspaces/<id>/')`: `ListObjectsV2` + `DeleteObjects` in pages);
  2. batch-deletes its `ToolInvocation` rows (the largest table) so the final cascade stays small;
  3. `DELETE FROM "Workspace" WHERE "id" = $1 AND "deletedAt" < …` in raw SQL; the rest cascades through FKs.
  - A failure on one workspace is logged and the next is tried; the next run retries it (every step is idempotent).
  - **Audit rows have no FK and are kept**, as §7 asks for the deletion record. A `workspace.purged` row (system actor) is written. (The §7 one-year audit retention isn't implemented anywhere yet; out of scope, noted in the threat model.)
  - The run is logged as `jobs.workspace_purge`.

### 8. Shared, schema, errors

- **Prisma:** `WorkspaceInvite` (story fields + `emailNormalized`, `tokenSealed String?`; indexes `[workspaceId, emailNormalized]` and `[invitedById, createdAt]`; FK cascade on workspace; `invitedById` without an FK so removed users don't block). `OperationType.EMAIL_DELIVERY`.
- **Migration** `20261216000000_s18_members` adds a partial unique index: one open invite per `(workspaceId, emailNormalized)`, `WHERE "acceptedAt" IS NULL AND "revokedAt" IS NULL`. Re-inviting revokes the old row first, and that includes expired ones. Who may invite an OWNER is enforced in the service.
- **Shared:** `packages/shared/src/members/` holds the invite, member, audit-query and export schemas, `maskEmail`, `normalizeEmail` and `canInviteRole` / the member rules if the web needs them for disabled-state reasons. `updateWorkspaceSchema` gains `settings`.
- **Error codes:** `MFA_REQUIRED` (403), `INVITE_INVALID` (404), `INVITE_EMAIL_MISMATCH` (403), `ALREADY_MEMBER` (409), `LAST_OWNER` (409), `PERSONAL_WORKSPACE` (409).
- **Audit actions:** `workspace.deleted`, `workspace.purged`, `workspace.exported`, `invite.created`, `invite.revoked`, `invite.accepted`, `member.added`, `member.role_changed`, `member.removed`, `member.left`, `audit.exported`.
- **Tenant guard:** add `WorkspaceInvite` to `TENANT_MODELS` (token resolution via raw SQL, §2).
- **Env:** `PUBLIC_WEB_URL` (default: the first `CORS_ORIGIN` outside production, required in production; validated like `PUBLIC_API_URL`: http(s) only, https in production, no credentials/query/fragment), `EMAIL_PROVIDER`, `RESEND_API_KEY`, `EMAIL_FROM`.

### 9. Web

- **Workspace switcher:** a "Create workspace" item opens a dialog (name), creates the workspace and switches to it.
- **Settings → Members** (`/settings/members`):
  - a table of members with a role select per row (disabled per the rules, with the reason as a tooltip), "Remove", and "Leave workspace" for yourself;
  - an "Invite" dialog (email, role) that afterwards shows "Invite emailed" or "Copy invite link";
  - a pending invites list with Revoke;
  - "Make owner" on a row (Owners only): `PATCH role=OWNER`, with an optional "Also make me an Admin" step.
  - Personal workspaces show "Create a team workspace to invite people".
- **Settings → General:** a `requireMfa` switch, disabled with a reason when your session isn't `aal2`. A **Danger zone** card with "Export workspace" (downloads JSON) and "Delete workspace" (type the name; disabled for personal).
- **`/invite` page** (outside the workspace shell, signed in):
  - reads `#token`, stores it in `sessionStorage` so it survives a login redirect, then clears the fragment with `history.replaceState`; removes it from `sessionStorage` after accept, on an invalid result, and on sign-out;
  - looks the invite up and shows "Join X as Role", Accept or "Signed in as other@ — sign out and use j•••@acme.com";
  - on Accept, switches to the workspace.
- **Audit log** (`/settings/audit`, `audit:read`): filters (action select, actor select from members, target type, date range), a keyset "Load more" table, a detail sheet showing metadata JSON as text, and "Export CSV".
- **`/account/security`** per §5, linked from the user menu.
- **MFA gate:** when the active workspace has `requireMfa` and `session.aal !== 'aal2'` (skipped under `VITE_DISABLE_AUTH`, matching the API's dev-bypass exemption), the shell shows "This workspace requires two-factor authentication" with "Set up now" or "Verify now" (depending on whether a verified factor exists; → `/account/security`) and "Switch workspace", instead of the pages. It doesn't call `activate` for that workspace. A global handler for `MFA_REQUIRED` refetches the session.

### 10. Security notes (threat model)

- **TM-41:** invite token theft or reuse; invite persistence after the inviter loses rights; privilege escalation via role changes (Admin→Owner, last-owner lockout, concurrent demotions); removed members keeping access; MFA bypass via the API or a self-lockout; export leaking secrets; cross-tenant audit reads; invite email as a spam/phishing relay.
- **Assumptions / residual risks:** Supabase email confirmation must be on (invite email match); access tokens stay valid up to 1 h after "sign out other sessions" or unenrol; API keys created before `requireMfa` stay valid; one-year audit retention is not yet implemented.
- **Checklist rows:**
  - SEC-AUTHZ-13 (member rules, workspace-row lock, key and invite revocation);
  - SEC-AUTH-05 (MFA enforcement);
  - SEC-DATA-xx (export excludes secrets; deletion destroys credentials immediately; purge after 30 days including S3 objects).

## Deviations from the story (named)

1. Accepting an invite uses a token in the body (`POST /api/invites/accept`), not in the path, to keep it out of logs.
2. Email goes through Resend + console adapters only. SES comes later behind the same interface.
3. Workspace export is a synchronous streamed download, not a job, so no stored export files.
4. Personal workspaces can't have members or be deleted. Team workspaces cover sharing. (Account / personal-data deletion: see Open questions.)
5. MCP OAuth grant revocation waits for S19; a TODO marks the revocation site in the members service.
6. Login history comes from Supabase webhooks later; the security page shows your own audited actions.
7. Ownership transfer is a role change to OWNER (multiple owners allowed), not a dedicated endpoint.

## Tasks

1. Schema and migration (`WorkspaceInvite` incl. `tokenSealed` and both indexes, `EMAIL_DELIVERY`, partial unique index), database exports, regenerate the client, apply to dev.
2. Shared: members/invite/audit/export schemas, `updateWorkspaceSchema.settings`, error codes, audit actions, `maskEmail`/`normalizeEmail`/`canInviteRole`, `Session.aal`, plus tests.
3. API:
   - `member-rules.ts` (pure) with a unit table (including `canInviteRole`);
   - a `lockWorkspace(tx, id)` helper used by every membership mutation and by delete;
   - `InvitesService` (create/list/revoke/lookup/accept; raw-SQL token resolution);
   - `MembersService` (list/role/remove/leave, key and invite revocation);
   - the workspace create, settings update (`requireMfa` + `aal2` check), delete and export services;
   - an MFA check in `AuthzGuard` with unit tests;
   - `EmailSender` (console, Resend), the `notifications.email.v1` job and handler;
   - the `AuditQueryService` list + CSV export;
   - `security-events`;
   - `StorageService.deletePrefix`, `WorkspacePurgeService` + its cron;
   - env validation (`PUBLIC_WEB_URL`, email provider rules);
   - `TENANT_MODELS`.
4. Integration (`members.int-spec.ts`, `invites.int-spec.ts`, `audit.int-spec.ts` extended, `workspace-lifecycle.int-spec.ts`):
   - every acceptance criterion (below);
   - route inventory;
   - tenant isolation, with fixtures `inviteId` and `memberUserId`; cases call **B's own team workspace id with A's `inviteId` / `userId`** (and A's workspace id), expecting 404;
   - `clientFor` gains an optional claims argument (for `aal`).
5. Web: switcher create, Members page, invite dialog, accept page, settings MFA switch + danger zone, audit page, account security page (enrol and verify paths), MFA gate, plus tests (axe on each page).
6. Docs: STRUCTURE (Members & audit), threat model TM-41 + entry points + assumptions, checklist rows, `SETUP.md` (Supabase email confirmation, email provider), `env.example`. Then the gate, a browser check (dev bypass: members, invite link, audit, export, delete a scratch workspace) and the PR.

## Acceptance criteria → tests

- **Removing a member revokes their keys and access immediately:**
  - B's key calls MCP, B is removed, the next MCP call gets 401; B's next `GET /projects` with that workspace header gets 404;
  - demoting B to Viewer revokes B's keys (`revokedAt` set) and re-promoting doesn't revive them;
  - pending invites created by B are revoked on B's removal; an OWNER invite created by an Owner is revoked when that Owner is demoted to Admin;
  - two Owners demoting each other concurrently: exactly one succeeds, one Owner remains (`LAST_OWNER` for the other).
- **`requireMfa` with an `aal1` session gives `MFA_REQUIRED` and is guided to enrol:**
  - integration test minting HS256 tokens with `aal: 'aal1'` and `'aal2'` (explicit header and header-less fallback);
  - `PATCH` setting `requireMfa: true` with `aal1` → `MFA_REQUIRED`; with `aal2` → ok;
  - guard unit test covers exemptions (authenticated routes, dev bypass, API keys) and fail-closed on unreadable settings;
  - web tests: the gate renders "Set up now" without a factor and "Verify now" with one; an `MFA_REQUIRED` response triggers a session refetch.
- **Invite tokens can't be reused, guessed or accepted by another email:** integration tests for a second accept → `INVITE_INVALID`, a random token → `INVITE_INVALID`, a wrong email → `INVITE_EMAIL_MISMATCH` (invite still usable afterwards), expired, revoked, deleted workspace, and two concurrent accepts (exactly one succeeds). The DB holds only the hash: the test checks no column of the row contains the token, and with `resend` configured `tokenSealed` is null after the job ran. The email operation's `input` is `{ inviteId }` only.
- **Every member/role/invite change is audited:** the integration test asserts, **through `GET /audit` of that workspace** (so `workspaceId` is right), the rows for invite create/revoke/accept, member added/role changed/removed/left and key revocations; plus `GET /audit` filters and the CSV.
- **Lifecycle:** export contains no secrets (checks in §7); delete cancels queued operations and revokes keys, invites and credentials; purge removes the DB rows and the S3 prefix (memory storage) and keeps audit rows.

## Verification

```bash
pnpm turbo run typecheck lint test build
pnpm --filter @specagentify/api test:integration
pnpm format:check
```

Manual run with `api` and `web-noauth`:

- create a team workspace;
- invite an email, copy the link, and open `/invite` (the dev user's email won't match, so the mismatch screen is expected; acceptance is covered by integration);
- change a role and see the audit log;
- export JSON and check it has no secrets;
- delete the scratch workspace.

## Review findings (rev 2)

Lens: security and correctness, avoiding over-complication. Claims in "What already exists" were checked against the code; corrections are folded into that section.

### Blocking

1. **Last-owner and role-rule races (write skew / TOCTOU).** Rev 1 checked "last owner" and the actor's role without any lock; two owners demoting or removing each other concurrently could both see two owners and leave zero, and an actor demoted mid-request (the guard checks the role before the transaction) could still finish. _Changed:_ §3 "Concurrency": every membership mutation, invite accept and workspace delete locks the workspace row with `FOR UPDATE` and re-reads actor and target inside the lock; concurrent-demotion test added.
2. **Pending invites survived the inviter losing rights.** A removed or demoted Admin could pre-create an invite for an alternate address and accept it later, defeating "removing access takes effect". _Changed:_ §3 revokes the member's pending invites on removal, and invites the new role couldn't create on demotion (`canInviteRole`), with audit rows and tests.
3. **Sealed invite link stored in `Operation.input`.** `GET /operations/:id` returns `input` to any member (Viewers included), so it exposed invitee addresses (an invites list is `members:manage`) and a reversible token copy, kept for 90 days. _Changed:_ §2 job input is `{ inviteId }`, `summary` has no address; the sealed token lives on the invite row (`tokenSealed`, standard `secretAad`) only until it is sent, accepted or revoked.

### Should-fix

4. **`requireMfa` couldn't be written.** `updateWorkspaceSchema` is strict `{ version, name }` and the service ignores settings. _Changed:_ §4 adds `settings.requireMfa` to the schema and service, plus audit metadata and tests.
5. **`WorkspaceInvite` in `TENANT_MODELS` broke token lookup/accept** (query by `tokenHash` without `workspaceId` throws `TenantScopeError`). _Changed:_ §2 resolves the token with one raw SQL select, then scopes everything by the returned `workspaceId`.
6. **Audit rows from `@Authenticated` routes and jobs would have `workspaceId = null`** (`RequestContext.workspaceId` is only set by the permission guard), so `invite.accepted` / `member.added` / `workspace.created` would never show in the audit log, failing an acceptance criterion. _Changed:_ explicit `workspaceId` on those records; the AC test reads through `GET /audit`.
7. **Workspace delete didn't stop queued jobs.** `cancelRequested` on a `QUEUED` op is only checked after the runner claims it, so a queued import would start against a deleted workspace. _Changed:_ §7 `QUEUED` → `CANCELLED`, `RUNNING` → `cancelRequested`, as in `OperationsService.cancel`.
8. **Purge left customer specs in S3 forever and did one giant cascade.** _Changed:_ §7 purge deletes the `workspaces/<id>/` prefix, batch-deletes `ToolInvocation` first, writes `workspace.purged`, and survives per-workspace failures.
9. **Env rules broke fresh dev setups.** `console` was the dev default but "any provider other than none needs `SECRETS_ENCRYPTION_KEYS`", which `env.example` leaves empty. _Changed:_ only `resend` needs keys (console never sees the link); `PUBLIC_WEB_URL` is validated like `PUBLIC_API_URL`.
10. **Invite email as a spam/phishing relay.** User-controlled workspace names went into emails, and the volume was effectively unbounded (20 workspaces × revoke/re-issue). _Changed:_ escaped plain-text content, and a 50-per-inviter-per-24h cap.
11. **Export safety test was wrong and the builder unspecified.** "No key matches `SENSITIVE_KEY`" fails on legitimate tool schemas (`token`/`password` parameters), and nothing stopped a spread row from leaking new columns or loading every tool at once. _Changed:_ §7 explicit select allowlists, streaming per project, trashed projects excluded, and a precise test.
12. **MFA UX dead end.** A user with an enrolled factor but an `aal1` session (Supabase doesn't force the challenge at sign-in) was only offered "Set up". _Changed:_ §5 and §9 add a verify path based on `getAuthenticatorAssuranceLevel` / `listFactors`, with web tests.
13. **Invite email match assumes verified emails.** _Changed:_ documented the Supabase email-confirmation requirement in SETUP and TM-41.
14. **Acceptance-criteria test gaps.** These were not tested: demotion revoking keys, the race, invite revocation, audit visibility through the API, the MFA toggle at `aal1`, header-less MFA fallback, the web gate, and queued-op cancellation on delete. _Changed:_ "Acceptance criteria → tests" now lists them.

### Nits (applied inline)

15. _Cut:_ the `make-owner` endpoint and `workspace.ownership_transferred`; transfer is `PATCH role=OWNER` (deviation 7).
16. _Cut:_ the `MemberAccessRevoked` no-op revoker list; it is now a `TODO(S19)` comment.
17. `listForUser` already filters deleted workspaces; dropped "verify, fix if not".
18. A concurrent invite create hitting the partial unique index → 409 `CONFLICT`, not 500.
19. Invite create must not be `@Idempotent` (the stored response would hold the token).
20. "Sign out other sessions" copy notes the 1-hour access-token tail.
21. `security-events` returns allowlisted actions and minimal fields only.
22. The web skips the MFA gate under `VITE_DISABLE_AUTH`; the QR code is rendered as `<img>`; audit metadata is rendered as text.
23. Residual risks (pre-existing keys under `requireMfa`, unimplemented one-year audit retention) are recorded in the threat model.
24. A concurrent create can exceed the 20-workspace limit by one; accepted, not worth a lock.

## Open questions

1. **Deleting a user's own data (personal workspace / account).** The story's user line says "export or delete my data" and §4 mentions account deletion, but personal workspaces can't be deleted. A soft-deleted personal workspace would also brick `resolve()`, because `personalOwnerId` is unique and `ensurePersonalWorkspace` returns the deleted row. _Recommendation:_ keep personal workspaces undeletable in S18 (export works for them), and track "delete my account" (Supabase user deletion + personal workspace purge + membership removal) as its own small story. If the user wants it now, the minimal version is "Reset personal workspace" (hard-delete its projects), not soft-deleting the workspace row.
2. **Per-inviter invite cap value.** 50 per 24 h across all workspaces is a guess. _Recommendation:_ keep 50 for now and make it a constant in shared; revisit when there are real teams.

## Decisions on the open questions

1. Personal workspaces stay undeletable in S18 (export works for them). "Delete my account" becomes its own small story later.
2. The per-inviter cap is 50 per 24 h, kept as a shared constant (`INVITES_PER_INVITER_PER_DAY`).
