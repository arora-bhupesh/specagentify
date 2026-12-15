# S21: Notifications and alerts — implementation plan

Status: implemented (rev 2, after the correctness/security and simplicity reviews)
Story: `.claude/plans/stories/s21-notifications-and-alerts.md`
Branch: `feat/s21-notifications` (from `main` at `53813f9`)

## Goal

Tell people when something needs them. Every alert shows in the app, behind a
bell with an unread count. People can also ask for some alert types by email.
A notification never contains secrets or payload data.

## What exists to build on

- **Jobs (S04)**
  - `OutboxService.enqueue(tx, contract, input, opts)` creates an `Operation` and
    its outbox row in the caller's transaction.
  - Handlers are registered with `@JobHandler(contract)`.
  - `SchedulerService.asLeader(name, task)` makes one worker run each tick.
  - `stop()` removes named intervals.
- **Email (S18)**
  - `EMAIL_SENDER` sends plain-text `EmailMessage`s. `emailProvider(config)`
    returns `console`, `resend` or `none`.
  - `publicWebUrl(config)` gives the web app's base URL.
  - `quoted()` lives in `invite-email.handler.ts`.
  - The queue `notifications` already exists.
- **OAuth (S08):** `OAuthTokenService`. A definitive failure moves
  `UpstreamOAuthState` to `ERROR` inside a transaction (on-demand, Test and
  background refresh all share this path).
- **API keys (S10):** `ApiKey.expiresAt?`, `revokedAt?`, `rotatedToId?` and
  `createdById`. Rotating a key sets the old key's `expiresAt` to the end of
  the grace period.
- **Activity (S12):** `ToolInvocation(projectId, ok, createdAt)`. Timestamps
  are UTC without time zone, so raw SQL compares against
  `timezone('UTC', now())`.
- **Shared helpers:** `keysetArgs` and `toPage` (`common/pagination/keyset.ts`),
  `redactSensitive` (`common/redaction.ts`), and the `@RequirePermission`
  routes, which accept user sessions only.

## Scope (deviations from the story)

| Story item                                | Decision                                                                           | Why                                                                                                                                                                                                   |
| ----------------------------------------- | ---------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `oauth.connection_error`                  | **Build**                                                                          | The acceptance criteria rely on it.                                                                                                                                                                   |
| `apikey.expiring` (7 d and 1 d)           | **Build**                                                                          | Source exists.                                                                                                                                                                                        |
| `activity.error_rate_spike`               | **Build, simple rule**                                                             | Named in the user story. The rule is at least 20 calls and at least 25 % errors in 15 min, with no baseline.                                                                                          |
| `operation.failed`                        | **Defer**                                                                          | Only the import commit and invite email jobs record a creator, and both people are already watching. Wiring it touches the runner and reaper hot path. The Operations page already filters by FAILED. |
| `credential.expiring`                     | **Defer**                                                                          | S07 credentials have no expiry date.                                                                                                                                                                  |
| `spec.update_detected`                    | **Defer**                                                                          | There is no scheduled spec check, which would be its own feature.                                                                                                                                     |
| `enrichment.ready`                        | **S15**                                                                            | Not built. S15 adds its own type.                                                                                                                                                                     |
| A per-type in-app switch                  | **Cut**                                                                            | In-app is always on. The only preference is email per type, which is all criterion 2 asks for.                                                                                                        |
| Workspace preference defaults             | **Cut**                                                                            | Built-in defaults per type, plus a per-person override.                                                                                                                                               |
| HTML email, webhook channel               | **Cut / defer**                                                                    | The S18 sender is plain text. Webhooks were a stretch goal.                                                                                                                                           |
| Emit → outbox → `notify.fanout.v1` → rows | **Rows written in the emitter's transaction.** Only email goes through the outbox. | Fan-out is one small query. Inline is atomic with the event and needs no job or `Operation` row.                                                                                                      |
| "At most once per hour"                   | **Once per target per UTC clock hour**, via the dedupe key                         | Race-free through a unique index. Two alerts can land minutes apart across an hour boundary. The OAuth alert also fires only when the profile _moves into_ ERROR.                                     |

## Design

### Shared (`packages/shared/src/notifications/notification.schema.ts`)

```ts
export const notificationTypes = [
  'oauth.connection_error',
  'apikey.expiring',
  'activity.error_rate_spike',
] as const;
export const notificationTypeInfo = {
  'oauth.connection_error': { label: 'An OAuth connection broke', defaultEmail: true },
  'apikey.expiring': { label: 'An API key is about to expire', defaultEmail: true },
  'activity.error_rate_spike': {
    label: 'A project’s error rate spiked',
    defaultEmail: false,
  },
} satisfies Record<NotificationType, { label: string; defaultEmail: boolean }>;
```

The same file also exports:

- `notificationSchema`: `{ id, type, title, body, link|null, readAt|null, createdAt }`;
- `notificationPreferencesSchema`: `{ emailAvailable, items: [{ type, label, email }] }`;
- `updateNotificationPreferenceSchema`: strict `{ email: boolean }`.

Every new export is also listed in `index.ts`, with unit tests.

### Database

```prisma
/// One per person per alert, in one workspace. Built from names and counts only.
model Notification {
  id          String    @id @default(uuid()) @db.Uuid
  workspaceId String    @db.Uuid
  workspace   Workspace @relation(fields: [workspaceId], references: [id], onDelete: Cascade)
  userId      String    @db.Uuid
  type        String    @db.VarChar(64)
  targetType  String    @db.VarChar(64)
  targetId    String    @db.Uuid
  title       String    @db.VarChar(200)
  body        String    @db.VarChar(1000)
  /// App-relative path built by the server from ids and slugs.
  link        String?   @db.VarChar(500)
  dedupeKey   String    @db.VarChar(200)
  emailedAt   DateTime?
  readAt      DateTime?
  createdAt   DateTime  @default(now())

  @@unique([userId, workspaceId, dedupeKey])
  @@index([userId, workspaceId, createdAt, id])
  @@index([createdAt])
}

/// Per person (not per workspace): only the email choice per type.
model NotificationPreference {
  userId    String   @db.Uuid
  type      String   @db.VarChar(64)
  email     Boolean
  updatedAt DateTime @updatedAt
  @@id([userId, type])
}
```

- **Tenant scoping:** `Notification` goes in `TENANT_MODELS`.
  `NotificationPreference` doesn't, because it belongs to the person.
- **New index:** `ToolInvocation` gains `@@index([createdAt])`, so the spike
  scan finds the projects active in the last 15 minutes.
- **Migration:** hand-written. It must not contain the known `ApiKeyProject` FK
  drop.
- **Retention:** the daily sweep deletes notifications older than 90 days.
- **Removed members:** `members.service.ts revokeAccess` deletes the person's
  notifications in that workspace when they are removed (role null).

### Emitting (`apps/api/src/notifications/`)

`NotificationsService.emit(tx: JobTx, event, now = new Date()): Promise<number>`.
`now` is a parameter so tests control the hour bucket.

**Events**

- The event is a union with one member per type, carrying ids, slugs, names
  and counts only:
  - `oauth`: `{ profileId, profileName, projectSlug }`
  - `apikey`: `{ keyId, keyName, createdById, expiresAt }`
  - `spike`: `{ projectId, projectSlug, projectName, calls, errors }`
- **Recipients** come from one query on memberships in a workspace that isn't
  deleted, filtered with the shared `can(role, permission)`:
  - `oauth.connection_error`: `credentials:write` (Owner and Admin).
  - `activity.error_rate_spike`: `tools:write` (Owner, Admin and Editor).
  - `apikey.expiring`: the creator, if they are still a member with
    `apikeys:manage:own`. Otherwise, members with `apikeys:manage`.
- **No recipients → return 0 before any insert.** The tenant guard throws on
  an empty `createMany`, and `emit` must never roll back its caller for an
  expected empty case.

**Content and storage**

- **Content** comes from the templates in `notification-templates.ts`:
  - user-controlled names are stripped of control characters, quoted and
    capped (`quoted()` moves to `common/text/quoted.ts`);
  - the finished title and body go through `redactSensitive` as a safety net;
  - no upstream error text, request data or token material, ever.
  - Links:
    - `oauth.connection_error` → `/projects/<slug>/credentials`
    - `apikey.expiring` → `/api-keys`
    - `activity.error_rate_spike` → `/projects/<slug>/activity`
- **Insert:** `tx.notification.createManyAndReturn({ data, skipDuplicates: true })`
  returns only the rows actually inserted. The dedupe keys are:
  - `oauth.connection_error:<profileId>:<UTC yyyy-mm-ddThh>`
  - `activity.error_rate_spike:<projectId>:<UTC hour>`
  - `apikey.expiring:<keyId>:<expiresAt epoch>:<7d|1d>`. Including `expiresAt`
    means an extended key warns again.
- **Email:** for each inserted row whose person has email on (their
  preference, else the default), enqueue one `notifications.alert-email.v1`
  job in the same transaction:
  - input `{ notificationId }`, the same shape as `inviteEmailJob`;
  - `EMAIL_DELIVERY` type, no `createdById`;
  - summary: "Alert email: <type label>".
  - It's skipped when `emailProvider(config) === 'none'`.
- **Module graph:** `NotificationsModule` imports `JobsModule` (for the outbox)
  and exports `NotificationsService`. The OAuth module imports
  `NotificationsModule`. There's no cycle, because `JobsModule` doesn't need
  notifications now that `operation.failed` is deferred.

### Email job (`NotificationEmailHandler`, `maxAttempts: 5`)

1. Load the notification by `{ id, workspaceId }`. If it's gone or already has
   `emailedAt`, do nothing.
2. Re-check everything at send time:
   - the workspace isn't deleted;
   - the person is still a member and **still passes the type's recipient
     permission** (`credentials:write`, `tools:write` or `apikeys:manage:own`);
   - **their email preference is still on**, so criterion 2 holds immediately.
3. Send plain text: the title, the body, `publicWebUrl + link +
?workspace=<id>`, and a footer, "Change these emails:
   `<web>/account/notifications`".
4. Set `emailedAt`. Like the invite email, a worker crash between the send and
   the write can repeat one email. That's acceptable.

### Wiring the sources

1. **OAuth (S08).** In `OAuthTokenService`'s definitive-failure transaction,
   when `count === 1` **and the state read before the refresh wasn't already
   `ERROR`**, look up the project slug (scoped by `workspaceId`) and `emit`. A
   forced Test that fails on a broken profile therefore adds nothing.
   - `failSignIn` (a failed interactive sign-in) is deliberately not wired: the
     person doing it sees the error.
2. **Scheduler.** A new interval tick `notifications.scan` runs every 15 min
   under `asLeader`, and is added to `stop()`.
   - **Key expiry.** Keys qualify when all of these hold:
     - not revoked, and `rotatedToId` is null (the old half of a rotation is
       left alone);
     - `expiresAt` falls between now and now + 7 d;
     - the workspace isn't deleted.

     The scan pages through all of them by `(expiresAt, id)` in batches of 200,
     with one transaction per key. The threshold is `1d` if the key expires
     within 24 h, else `7d`. The dedupe key makes repeats no-ops.

   - **Error spike.** One SQL query:
     - finds projects with invocations in the last 15 min (using the new
       `createdAt` index) that aren't trashed and whose workspace isn't deleted;
     - groups by project and keeps those with `calls >= 20` and
       `errors * 4 >= calls`;
     - then runs one transaction per project. The hour bucket dedupes.

     The constants live in `error-spike.ts`.

### API (`@RequirePermission('workspace:read')`, user sessions only)

| Route                                 | Purpose                                                                                                                                                                                              |
| ------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `GET /notifications?cursor&limit`     | The caller's notifications in this workspace, newest first, via `keysetArgs` and `toPage` on `(createdAt, id)`.                                                                                      |
| `GET /notifications/unread-count`     | `{ count }`, capped at 100.                                                                                                                                                                          |
| `POST /notifications/:id/read`        | 204. `:id` goes through a UUID pipe, so a bad id is a 404, not a 500. The update matches `{ id, userId, workspaceId }`; nothing matched is a 404. Marking an already-read notification read is fine. |
| `POST /notifications/read-all`        | 204.                                                                                                                                                                                                 |
| `GET /notification-preferences`       | `{ emailAvailable, items }`, merged with the defaults.                                                                                                                                               |
| `PUT /notification-preferences/:type` | Upsert `{ email }`. An unknown type is a 404; a body with extra keys is a 400.                                                                                                                       |

These are personal settings, not security actions, so nothing is audited.

### Web

- **Bell.** It sits in the sidebar above the user menu, so it also appears in
  the mobile drawer.
  - It's a "Notifications" button with a count badge ("99+" past 99) and the
    accessible name "Notifications, N unread".
  - The count refetches every 60 s and on window focus.
  - It opens a `DropdownMenu` with:
    - the latest 20 notifications, unread ones marked;
    - clicking one marks it read and navigates to its link, only if the link
      starts with `/` and not `//`;
    - "Mark all read" and a "Notification settings" link;
    - empty and error states.
- **Settings page.** `/account/notifications`, linked from the user menu and
  the panel.
  - It lists the alert types, says that in-app is always on, and has an Email
    `Switch` per type.
  - A switch is disabled while it saves, then the list refetches. A failed save
    shows a toast.
  - The Email switches are disabled, with a note, when `emailAvailable` is
    false.
- **Workspace in links.** `WorkspaceProvider` honours `?workspace=<id>` when
  the id is one of the person's workspaces. It switches to that workspace,
  remembers it, then removes the parameter. Email links therefore open the
  right workspace.

### Tests

- **Unit**
  - Templates: names quoted and capped; no secrets survive, including a profile
    named like a token; links are built from slugs.
  - The spike rule at its boundaries.
  - Recipient rules.
  - The email handler sends nothing when:
    - the preference is off;
    - the person was demoted;
    - the email was already sent;
    - the workspace is deleted.
  - The key-expiry threshold and dedupe key.
- **Integration** (`notifications.int-spec.ts`)
  - **OAuth failure** (stubbed token endpoint, S08 harness):
    - one notification each for the Owner and Admin, none for the Editor or
      Viewer;
    - a second, forced Test failure while the profile is in ERROR adds nothing;
    - emit called twice with the same injected `now` adds nothing, and the
      next hour adds one.
  - **Email** (`EMAIL_SENDER` overridden with a fake):
    - default on: the job sends one email, with a link carrying `?workspace=`;
    - email turned off after the emit and before the job: nothing is sent;
    - the person is demoted before the job: nothing is sent.
  - **No recipients:** an OAuth failure in a workspace where nobody may be
    notified still lands the ERROR state.
  - **Key expiry scan:**
    - creator notified at 7 d and again at 1 d, never twice;
    - an extended expiry warns again;
    - revoked keys and the old key of a rotation are skipped;
    - a removed creator falls back to the admins.
  - **Error-rate spike:** seeded invocations above the threshold notify Owner,
    Admin and Editor. Below the threshold, or in a trashed project, nothing.
  - **Routes:**
    - list, unread count, mark read, mark all read;
    - another person's notification, or a bad id, gives 404;
    - preferences GET and PUT, with 404 and 400 cases.
  - **Removal** deletes the person's notifications.
  - **No secrets** in any stored title or body.
  - **Suite updates:** the route inventory, and the tenant-isolation registry
    with a victim notification fixture.
- **Web**
  - Bell: count, panel, mark read and navigate, mark all read, an unsafe link
    not followed.
  - Settings: toggle, failure toast, email disabled when unavailable.
  - Workspace-from-URL switching.
  - axe checks.

### Docs

- **Story file:** ticks and deviations.
- **`.agents/repos/api/SETUP.md`:** a "Notifications (S21)" section on adding
  a type, covering:
  - the shared union;
  - the template;
  - the recipient permission;
  - calling `emit` in the transaction;
  - the dedupe key;
  - never putting error text or payloads in a notification.
- **Other docs:** STRUCTURE, and the plans README row.
- **Threat model:**
  - the new routes and the scheduler tick;
  - a TM row covering secrets in notifications, cross-tenant or stale
    recipients, link and name injection, and email loops or floods;
  - a checklist SEC row.

## Acceptance criteria mapping

1. **One per affected admin per hour.** Comes from:
   - recipients with `credentials:write`;
   - firing only on the move into ERROR;
   - the unique `(user, workspace, dedupeKey)` with an hour bucket.

   Tested with an injected clock.

2. **Email off stops emails immediately.** The handler re-reads the preference
   right before sending. Tested.
3. **No secrets or payload data.** Templates take names and counts only, then
   pass through `redactSensitive`. Tested in unit and integration tests.

## Verification

```bash
pnpm turbo run typecheck lint test build
pnpm --filter @specagentify/api test:integration
pnpm format:check
```

**Browser check** (`web-noauth` + api + worker):

1. Create a key that expires in 3 days.
2. Let the worker's scan run, or call it.
3. Check the bell count and panel, mark read, and that the link opens API keys.
4. Toggle email on the settings page.
5. Clean up the test key.
