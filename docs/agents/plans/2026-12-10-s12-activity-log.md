# S12: Activity log (invocations, redaction, retention)

Story: `.claude/plans/stories/s12-activity-log.md`. Fixes legacy W15 (no
redaction, no retention). Builds on S09 (`ToolInvocation`, recorder), S11 (MCP
traffic) and S04 (daily retention). Unblocks S16 (dashboard stats) and S17.

## Context

Every tool call (console and MCP) already writes a `ToolInvocation` row (S09),
with payloads only when the project's `logPayloads` setting is on. S12 makes
the log useful and safe: a filterable list, details, export and stats, a
proper redaction pipeline, per-project caps and encryption, and retention.

The permissions already exist: `activity:read` (all roles, metadata) and
`activity:read:payloads` (Editor and up).

## Decisions (deviations marked ✱)

1. **Settings stay in `Project.settings` JSON** ✱ (the story suggested new
   columns; S09 already put `logPayloads` and `activityRetentionDays` there,
   typed by `projectSettingsSchema`). Changes:
   - `logPayloads: boolean`, **default stays `false`** ✱ (privacy first; the
     story's `'full' | 'metadata-only'` is the same switch).
   - `activityRetentionDays`: default 30, max raised 90 → **365**.
   - New `payloadCapKb`: default 64, 1–512 (per side).
   - New `redactPaths: string[]` (≤ 50, each ≤ 200 chars): dot paths into
     arguments/output, `*` matches any key or array index
     (`customer.email`, `items.*.ssn`).
   - New `encryptPayloads: boolean` (default false).
2. **Redaction** (`common/redaction.ts`, pure): `redactPayload(value,
{ keys, paths })`, applied before anything is stored:
   - the existing `SENSITIVE_KEY` (password, secret, token, authorization,
     cookie, api key…) plus PII keys matched on the normalised name
     (`ssn`, `socialsecuritynumber`, `cvv`, `cvc`, `cardnumber`,
     `creditcardnumber`);
   - the credential parameter names in play for this call (header/query
     names of the resolved auth profile, e.g. a custom `X-Partner-Key`);
   - the project's `redactPaths`;
   - credential-looking values anywhere (`SENSITIVE_VALUE`), plus the
     existing scrubbing of the call's secrets and of sensitive argument
     values echoed in the output.
   - Marker stays `•••` ✱ (already used by audit and S09) rather than
     `"[REDACTED]"`.
3. **Recorder owns payload handling.** `ExecutionService` passes raw args,
   output / failure details, the call's secrets and credential names;
   `InvocationRecorder` applies settings: skip (logging off) → redact → cap at
   `payloadCapKb` (`{ truncated, preview }` as today) → optionally seal with
   SecretBox, stored as `{ "$sealed": "<v1…>" }`, AAD
   `ToolInvocation/<id>/input|output`. If sealing fails (no keys configured)
   the payload is dropped and the row says so (`payloadsUnavailable`), never
   stored in clear.
4. **API** (`apps/api/src/activity/`), all `activity:read`:
   - `GET /api/activity` — filters `projectSlug`, `toolId`, `apiKeyId`,
     `status=ok|error`, `errorCode`, `caller=MCP|CONSOLE`, `from`, `to`;
     keyset on `(createdAt desc, id desc)`, limit ≤ 100. One route with a
     `projectSlug` filter instead of a second project route ✱.
   - `GET /api/activity/:id` — metadata + the error hint; `input`/`output`
     only with `activity:read:payloads` (decrypted when sealed), otherwise
     `payloads: 'hidden'`. Values: `'shown' | 'hidden' | 'not-logged' |
'unavailable'`.
   - `GET /api/activity/export?format=csv|json&…filters` — metadata only ✱
     (no payloads in bulk files), ≤ 10 000 rows, streamed in 1 000-row keyset
     batches, `Content-Disposition: attachment`. CSV cells that start with
     `= + - @` are prefixed with `'` (formula injection). Audited
     `activity.exported` with the filter and row count.
   - `GET /api/activity/stats?projectSlug&range=7d|30d` — calls per day,
     error rate, p50/p95 latency, top 10 tools; one raw SQL per figure,
     workspace-scoped explicitly.
   - List rows carry project slug/name, tool name, key name (looked up for
     the page's key ids, scoped by workspace) and caller.
5. **Indexes.** `(workspaceId, createdAt, id)` and `(projectId, createdAt,
id)` replace the two-column ones (exact keyset order); add `(apiKeyId,
createdAt)`. Acceptance: first page over 100k rows < 100 ms locally, plan
   uses an index scan (integration test seeds 100k rows with
   `generate_series` and checks `EXPLAIN`).
6. **Retention** in the existing daily `RetentionService` sweep: delete rows
   older than their project's `activityRetentionDays` (default 30 when unset
   or malformed) in 5 000-row batches with a 100 ms pause between batches.
   Logged in the existing `jobs.retention` line ✱ (S04 decided maintenance
   has no `Operation` row). Monthly partitioning noted as the next step past
   ~10M rows.
7. **Web** (`apps/web/src/features/activity/`):
   - Workspace **Activity** page (replaces "coming soon") and a project
     **Activity** tab, both the same `ActivityView` (project fixed on the
     tab).
   - Filters synced to URL search params: status, caller, error code, time
     range quick filters (last hour / 24 h / 7 d / 30 d / all), project
     (workspace view), tool (project view), API key (only for people who can
     list keys). "Errors only" and "last hour" are one click.
   - Table: time, tool, project, caller/key, status, HTTP, latency, error
     code; infinite "Load more".
   - Detail dialog: metadata, request id (copy), error message + hint + a
     link to where to fix it (credentials tab, environments, tool page,
     API keys), payload viewers or the reason they're not shown, and
     **Replay in Try it** (navigates with the logged args; masked values are
     removed and listed as "re-enter these").
   - Export button (CSV/JSON of the current filter).
   - Project settings: an **Activity** section for the settings in 1.
8. **Deferred ✱**: saved filters (the URL is bookmarkable); stats UI (S16).

## Files

```text
packages/shared/src/activity/activity.schema.ts   query, item, detail, stats
packages/shared/src/projects/project.schema.ts    settings fields
packages/database/prisma/schema.prisma + migration (indexes)
apps/api/src/common/redaction.ts                  redactPayload (+ spec)
apps/api/src/execution/invocation-recorder.service.ts (+ spec)
apps/api/src/execution/execution.service.ts       hands raw payloads over
apps/api/src/activity/{activity.module,controller,service,export,stats}.ts
apps/api/src/jobs/retention.service.ts            activity sweep
apps/web/src/features/activity/*                  view, filters, detail, api
apps/web/src/features/projects/activity-settings-form.tsx
apps/web/src/features/tools/try-it.tsx            replay state
```

## Tests

- Unit: `redactPayload` (nested, arrays, case-insensitive keys, PII names,
  credential names, paths with `*`, values), recorder (off / redact / cap /
  seal / seal failure), CSV escaping, stats/filters query building where
  pure.
- Integration (`activity.int-spec.ts`): a call with an `Authorization`
  argument and `{ password: "x" }` body is stored redacted (acceptance);
  `logPayloads` off stores none; custom paths; sealed payloads at rest and
  decrypted for Editors; Viewer sees `hidden`; every filter; cursor
  stability with equal timestamps; export CSV/JSON + audit + 10k cap;
  stats; retention deletes only expired rows per project setting; 100k-row
  first page and `EXPLAIN`. Route inventory + tenant-isolation registry.
- Web (Vitest): filters ↔ URL sync, detail (hidden / shown payloads, hint
  link), replay navigation, export call, settings form, axe.

## Verification

```bash
pnpm turbo run typecheck lint test build
pnpm --filter @specagentify/api test:integration
pnpm format:check
```

Manual: run API + web, make console calls, check the Activity page, detail,
replay, export and settings in the browser preview.

## Rev 2 (after independent review)

Changes that override the decisions above:

1. **Retention never breaks the sweep.** Read `id, settings` of all projects
   with raw SQL (the tenant guard blocks cross-tenant model reads), parse
   `activityRetentionDays` in JS with a fallback of 30 per field, then delete
   per project (`… WHERE "projectId" = $1 AND "createdAt" < cutoff LIMIT
5000`, using the project index). The activity step has its own try/catch
   so a failure can't stop the other clean-ups.
2. **Stats SQL:** counts cast to `int`, optional project filter built with
   `Prisma.sql`/`Prisma.empty`, `projectSlug` resolved through the guarded
   client first; raw SQL filters on both `workspaceId` and `projectId`.
   Three queries: totals (count, errors, p50, p95), per day, top tools.
3. **Routes:** `export` and `stats` declared before `:id`; a non-UUID id →
   404 (as `OperationsService` does).
4. **Export:** `StreamableFile(Readable.from(generator))` (backpressure; an
   aborted download ends the generator). The audit `activity.exported` is
   written in the generator's `finally` with the real row count. Errors
   after the first byte can't become JSON errors (documented). Web: a
   `fetch` → blob → object-URL helper with the Bearer header; the filename is
   built client-side. Export gets a tighter throttle (10/min).
5. **Migration** written by hand (only DROP/CREATE INDEX), then checked with
   `prisma migrate diff` so no raw-SQL constraint or partial index is
   dropped. The `(apiKeyId, createdAt)` index is dropped from the plan.
6. **Perf test:** separate spec file; 100k rows over two workspaces via
   `generate_series`, then `ANALYZE`; `EXPLAIN` a hand-written equivalent of
   the list query and assert an index scan on the new index; timing is
   logged, not asserted. Cursor stability uses rows with identical
   `createdAt` inserted via raw SQL and the existing `keysetArgs`/`toPage`.
7. **Replay keeps args out of URLs:** router `state` only. Disabled when the
   payload is truncated, hidden, unavailable or the tool is gone. Masked
   values are found with `includes('•••')` (partial masks like
   `Bearer •••`).
8. **Redaction:**
   - string outputs that parse as JSON are redacted in parsed form;
   - `redactPayload` returns `{ value, found }`: the values it masked (keys,
     PII, paths) so their echoes elsewhere in the payload are scrubbed too
     (one walk);
   - tests include header lists like `[{ name: 'Authorization', value }]`.
9. **Encryption:** AAD via `secretAad('ToolInvocation', id, 'input'|'output')`.
   Enabling `encryptPayloads` without encryption keys is rejected by the
   settings update (`ENCRYPTION_NOT_CONFIGURED`-style 400); a seal failure at
   runtime stores no payload and logs a warning (no stored marker;
   `'unavailable'` is only for decrypt failures). Docs: keep retired
   encryption keys at least 365 days (activity rows aren't re-sealed).
10. **CSV:** RFC 4180 quoting; string cells starting with `= + - @`, tab or
    CR get a `'` prefix.
11. **Smaller:** settings fields go into the existing general settings form;
    the detail view prompts "turn on payload logging" for `not-logged`; the
    tenant-isolation registry gets an `invocationId` fixture; saved filters
    are recorded as an explicit follow-up.
