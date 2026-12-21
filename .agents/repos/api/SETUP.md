# API (`apps/api`) — setup

Package: `@specagentify/api` — NestJS 11 HTTP API, global prefix `/api`.

## Env

Copy `apps/api/env.example` → `apps/api/.env` (every variable is documented
there). The API validates env at boot and **refuses to start in production**
with `DISABLE_AUTH=true`, `OUTBOUND_ALLOW_PRIVATE=true`, an HS256
`SUPABASE_JWT_SECRET`, missing `SUPABASE_URL`, missing
`SECRETS_ENCRYPTION_KEYS`, `CORS_ORIGIN=*`, or a non-TLS `RABBITMQ_URL`
(`amqp://` instead of `amqps://`) — all problems are listed at once. The
worker also refuses to start in production without `RABBITMQ_URL`.

## Scripts

```bash
pnpm --filter @specagentify/api dev                # API (port 3000)
pnpm --filter @specagentify/api dev:worker         # worker (health on 3002); `pnpm dev` runs both
pnpm --filter @specagentify/api test               # unit (Jest)
pnpm --filter @specagentify/api test:integration   # real Postgres, see below
pnpm --filter @specagentify/api build
```

### Integration tests

`test/integration/**/*.int-spec.ts` boot the real `AppModule` against Postgres.
Each run migrates a throwaway schema (`it_<id>`) and drops it afterwards
(`KEEP_INTEGRATION_SCHEMA=1` keeps it for inspection). Defaults to the
compose database (`pnpm db:up`); override with `INTEGRATION_DATABASE_URL`.
The job suite (`jobs.int-spec.ts`) also needs RabbitMQ (compose, or
`INTEGRATION_RABBITMQ_URL`); it uses its own topology prefix and deletes it.
Use `createTestApp([TestController])` to mount test-only controllers.

## Security primitives (S01) — use these, don't re-invent them

| Need                      | Use                                                                            | Notes                                                                                                                                                                                                                                        |
| ------------------------- | ------------------------------------------------------------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expected error            | `throw new AppException('NOT_FOUND', { details, headers })`                    | Codes live in `@specagentify/shared` `errorCodes`; add new codes there. Every error body has `code`, `message`, `requestId`, optional `hint`/`details`.                                                                                      |
| Validate input            | `new ZodValidationPipe(sharedSchema)`                                          | 400 `VALIDATION_FAILED` with `details.fieldErrors` keyed by dotted path.                                                                                                                                                                     |
| Who is calling            | `@CurrentPrincipal()`                                                          | `Principal` (user today; API key / OAuth client later). Workspace-scoped routes take `@ActiveWorkspace()` instead (see Authorization below).                                                                                                 |
| Store a secret            | `SecretBoxService.seal(value, secretAad('Model', rowId, 'field'))`             | AES-256-GCM; ciphertext is bound to row + field. Never return secrets; expose `hint()` only. `needsRotation()` flags old key ids.                                                                                                            |
| Call an external URL      | `SafeHttpClient.request({ url, egress: { purpose, workspaceId, projectId } })` | https only (http in dev), private/metadata IPs blocked after DNS, redirects re-checked, credentials dropped cross-origin, timeout + size caps. With `projectId` the host must match the project's environments (`ProjectEgressPolicy`, D17). |
| Security-relevant action  | `AuditService.record({ action, target, metadata }, tx)`                        | Pass the transaction so audit commits with the change. Add actions to `auditActions` in shared. Metadata must be a summary: secret-looking keys/values are rejected. Table is append-only (DB trigger).                                      |
| Retry-safe mutation       | `@Idempotent()` on the handler                                                 | Requires `Idempotency-Key` (≤128 chars); same key + same request replays (`Idempotent-Replayed: true`); different request → 409.                                                                                                             |
| List endpoint             | `paginationQuerySchema` + `keysetArgs()` / `toPage()`                          | Opaque cursors; stable `(sortField, id)` ordering.                                                                                                                                                                                           |
| Readiness of a dependency | `HealthService.register('name', check)`                                        | `/api/health/live` (process) vs `/api/health/ready` (deps, 503 when degraded).                                                                                                                                                               |

## Authorization and tenancy (S02) — every route, every query

Guards run in order: rate limit → `SupabaseAuthGuard` (who) → `AuthzGuard`
(may they, in which workspace). Deny by default.

| Need                         | Use                                                                                 | Notes                                                                                                                                                                                                                                               |
| ---------------------------- | ----------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Route open to anyone         | `@Public()`                                                                         | Health only, so far.                                                                                                                                                                                                                                |
| Signed-in user, no workspace | `@Authenticated()`                                                                  | `GET /auth/me`, `GET /workspaces`.                                                                                                                                                                                                                  |
| Workspace-scoped route       | `@RequirePermission('projects:write')` + `@ActiveWorkspace() ctx: WorkspaceContext` | Workspace from `X-Workspace-Id`, else the user's last used, else personal (provisioned on demand). Not a member → **404**; role lacks permission → **403** with a plain-language reason. `{ workspaceParam: 'id' }` takes it from the path instead. |
| Load a project               | `ProjectAccessService.requireProject(ctx, slug, permission)`                        | The single entry point for project-owned data. Never "load by id then check".                                                                                                                                                                       |
| Query a tenant model         | Always put `workspaceId` in `where` / `data`                                        | `tenantGuardExtension` throws on any unscoped query of a model in `TENANT_MODELS` (add new tenant models there). Rows can't move workspaces.                                                                                                        |
| Concurrent edits             | `version` in the body + `updateMany({ where: { id, workspaceId, version } })`       | 0 rows → `VERSION_CONFLICT` with `details.current` so the UI can show a merge prompt.                                                                                                                                                               |
| Permission matrix            | `@specagentify/shared` `rolePermissions`                                            | Changes are security decisions: the shared test pins the matrix.                                                                                                                                                                                    |

**Adding a route** (the integration suite fails until you do all three):

1. Decorate it (`@Public`, `@Authenticated` or `@RequirePermission`).
2. Add it to the reviewed access table in
   `test/integration/route-inventory.int-spec.ts`.
3. If it's workspace-scoped, add a case to
   `test/integration/tenant-isolation/registry.ts` (attacker in another
   workspace must get 404 with the victim's ids).

## Background jobs (S04) — outbox, worker, Operations

The API **never talks to RabbitMQ**. It writes an `Operation` row and an
`OutboxMessage` in the caller's transaction; the worker (`main.worker.ts`)
relays outbox rows to the broker, consumes them, and runs the scheduler.
ESLint blocks broker imports outside `src/messaging/` and publishing outside
the relay (D16).

| Need                     | Use                                                                    | Notes                                                                                                                                                      |
| ------------------------ | ---------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Define a job             | `defineJob({ type: '<queue>.<name>.v1', operationType, input })`       | Queue = first segment (`import`, `enrichment`, `maintenance`, `notifications`). `input` is a Zod schema; stored on `Operation.input` (≤ 16 KB, refs only). |
| Start background work    | `outbox.enqueue(tx, job, input, { workspaceId, projectId?, summary })` | **Must** be inside `prisma.$transaction` (compile error otherwise). Rolled back → nothing runs.                                                            |
| Implement it             | `@Injectable() @JobHandler(job) class X { run(ctx) }`                  | Return small stats (→ `output`, ≤ 16 KB). Register the providing module in `WorkerModule.forRoot({ handlers })`.                                           |
| Retry or fail            | throw `RetryableJobError` / `NonRetryableJobError`                     | Retries: 10 s / 1 m / 10 m (or `Retry-After`), then FAILED + dead-lettered (admins requeue). Unknown errors retry; their text never reaches users.         |
| Non-idempotent DB effect | `ctx.once('step', (tx) => …)`                                          | Runs once per operation + step across retries and redeliveries.                                                                                            |
| Long job                 | `ctx.setProgress(done, total)`, `ctx.throwIfCancelled()`               | Progress bar in the UI; cooperative cancel. Finish within RabbitMQ's 30 min `consumer_timeout` or split the work.                                          |

Delivery is at-least-once; the runner makes it effectively once: every state
change matches `(status, attempt)`, stale/duplicate messages are acked and
skipped, and the **reaper** (every minute, advisory-lock leader) restarts runs
whose heartbeat stopped (worker crash) or whose message was lost. Retention
(daily) deletes finished operations after `OPERATIONS_RETENTION_DAYS`.

**Adding a job:** contract with `defineJob` → handler with `@JobHandler` →
handler module in `WorkerModule.forRoot({ handlers })` → enqueue from a
service inside its transaction → unit-test the handler; add a scenario to
`jobs.int-spec.ts` if it has new failure modes.

Topology: `sa.jobs` (direct, routing key = queue name) → `sa.import`,
`sa.enrichment`, `sa.maintenance`, `sa.notifications`; exhausted messages go
via `sa.jobs.dlx` to `sa.dead` (14 days). Declared on every connect.
Changing `RABBITMQ_QUEUE_TYPE` on an existing broker fails with
`PRECONDITION_FAILED`: delete the queues first.

## OpenAPI import (S05) — `src/imports/`

Two phases. `POST /projects/:slug/imports/preview` loads the spec (upload key
scoped to the workspace, URL via SafeHttpClient, or paste ≤ 900 KB), parses
and hardens it (`spec-parse.ts`, pure), stores normalised JSON in S3 under
`workspaces/<ws>/specs/<projectId>/<sha256>.json`, and saves an
`ImportPreview` with the diff (30 min). `POST …/:previewId/commit`
(Idempotency-Key) enqueues `import.openapi-commit.v1`; the worker
(`ImportCommitService`) regenerates from the stored bytes and applies the diff
in one transaction, refusing if `Project.toolsVersion` moved.

- Planning is pure and shared by preview and worker: `import-plan.ts`
  (`analyzeSpec`, `computeImportPlan`). Same bytes + stored options → same
  names and buckets.
- Tool names are stable: existing refs keep theirs; new tools are suffixed
  past every name in the project.
- Every tool write bumps `Project.toolsVersion` (S11 cache key); a no-op
  import writes nothing.
- Integration tests swap `StorageService` for `test/integration/memory-storage.ts`
  via `createTestApp([], (b) => b.overrideProvider(StorageService).useValue(…))`.

## Tools (S06) — `src/tools/`

- **What agents see** comes from one helper: `effectiveTool(row)` →
  `wirePreview()` (`tools/effective.ts`): base ⊕ enrichment ⊕ overrides, names
  and `enabled` from the row's columns. The MCP server (S11) must use it too.
- **Edits** are a JSON merge patch of the override layer (`null` resets).
  Raw schemas aren't editable (argument descriptions are). Safety can only get
  stricter. A save that adds a critical lint finding is refused
  (`TOOL_DEFINITION_UNSAFE`); `reviewed: true` clears `reviewRequired`.
- **Every write** is scoped by `(id, workspaceId, projectId)`, matches
  `version`, bumps `tool.version` and `Project.toolsVersion` in one
  transaction, and audits field names (never values).
- **Manual tools** become a one-operation OpenAPI document and go through
  `generateTools`, so their argMap matches imports. Only manual tools and
  tools no longer in the spec can be deleted.

## Upstream credentials (S07) — `src/upstream-auth/`

- Secrets are sealed with `SecretBoxService` (AAD from `profileAad(id)`) and
  leave the API only as `hasSecret` + `secretHint` (`toAuthProfile`).
- PATCH: omitted `secret` keeps it, `null` clears it, a string replaces it.
- `AuthResolver.describe()` says which profile applies (no secret);
  `resolve()` opens it and returns lower-case `headers` / `query` that S09
  must **set**, overriding any same-named tool argument. It fails closed
  (`CREDENTIAL_UNAVAILABLE`).
- The daily `jobs.secret-rotation` tick re-seals rows under the active key;
  add new sealed tables to `SecretRotationService`.

## Upstream OAuth2 (S08) — `src/upstream-auth/oauth/`

- `OAUTH2` profiles keep the client secret in `secretSealed`; tokens live in
  `UpstreamOAuthState` (one row per profile, sealed with `accessAad` /
  `refreshAad`), sign-ins in `OAuthAuthorizationRequest` (hashed state,
  sealed PKCE verifier).
- `OAuthTokenService.getAccessToken` is the only way to a token: it caches,
  dedupes in process and takes a database lease (`leaseId`) across
  processes, and writes results back only while holding the lease. Anything
  that wipes tokens uses `wipedState()`, which also drops the lease.
- Failures: a definitive provider answer (`invalid_grant`, `invalid_client`)
  sets `ERROR` and calls fail with `UPSTREAM_AUTH_NOT_CONNECTED`; a transient
  one backs off per profile (`UPSTREAM_AUTH_UNAVAILABLE` + `retryAfterMs`).
- The redirect URI is `${PUBLIC_WEB_URL}/oauth/callback` (else the first
  `CORS_ORIGIN`); the web page posts
  the code to `POST /oauth/complete` (authenticated).
- The worker's `jobs.oauth-refresh` tick (5 min) refreshes tokens expiring
  within 10 minutes. Locally the token URL may be `http://localhost`;
  integration tests use `test/fakes/oauth-server.ts`.

## Agent API keys (S10) — `src/api-keys/`

- Format `sa_<live|test>_<publicId>_<secret>_<check>`; `parseKey` rejects
  typos without a lookup, `sa_test_` keys are refused in production.
- Only `HMAC-SHA256(API_KEY_PEPPER, secret)` is stored. Generate the pepper
  with `openssl rand -base64 32`; it is required in production. Changing it
  invalidates every key.
- `ApiKey` / `ApiKeyProject` are **not** tenant-guarded (auth looks keys up by
  `publicId`): `ApiKeysService` scopes every query by `workspaceId` itself.
- Create and rotate return the full key once: never make them `@Idempotent`
  (the replay store would keep the key).
- Agent routes use `@ApiKeyAuth()` (not `@Public()`); the handler gets the
  `ApiKeyPrincipal` with `@CurrentApiKey()`. Auth checks revocation, expiry,
  that the creator may still hold keys, and drops deleted projects — no cache.

## Tool execution (S09) — `src/execution/`

- `ExecutionService.execute(call)` is the only way to call an upstream tool
  (console and MCP). Tool-level failures are **results**
  (`ExecutionResult.error.code`, typed in shared); it throws only for
  not found / forbidden.
- Arguments are validated with Ajv 2020 (lenient regexes, OAS formats); a
  schema that can't compile → `TOOL_SCHEMA_INVALID`.
- Credentials always win (`applyCredential`). Every credential value is
  scrubbed from what we return or store (`scrubSecrets`); payloads are stored
  only when the project's `logPayloads` is on (`redactSensitive`, 16 KB cap).
- Read-only = HTTP method (`GET`/`HEAD`/`OPTIONS`). Anything else needs the
  key's `mcp:tools:call:write` or the console's `confirmed: true`.
- Retries only for safe methods within the call's deadline; per-project
  concurrency (`maxConcurrentCalls`) and a per-origin circuit breaker live in
  memory per instance.
- Tests talk to a fake upstream on 127.0.0.1 (`OUTBOUND_ALLOW_PRIVATE=true`).

## Activity log (S12) — `src/activity/`, `InvocationRecorder`

- Every tool call writes a `ToolInvocation` row (`InvocationRecorder`).
  Payloads only when the project's `settings.logPayloads` is on (default
  off); then `redactPayload` (credential and PII keys, the call's credential
  header/query names, `settings.redactPaths`, credential-looking values,
  echoes), cap at `payloadCapKb`, and optional SecretBox sealing
  (`encryptPayloads`, AAD `ToolInvocation:<id>:input|output`). A seal
  failure stores no payload, never plaintext.
- Project settings updates use `projectSettingsPatchSchema` (only the keys
  sent). Never `.partial()` a schema with defaults for a PATCH: Zod fills the
  defaults in and resets the other settings.
- `GET /api/activity` (filters + keyset on `(createdAt, id)`), `/:id`
  (payloads only with `activity:read:payloads`), `/export` (metadata only,
  CSV/JSON, ≤ 10 000 rows, streamed, audited `activity.exported`), `/stats`
  (S16). Indexes `(workspaceId|projectId, createdAt, id)`.
- Retention: the daily `RetentionService` sweep deletes rows older than each
  project's `activityRetentionDays` (5 000-row batches). Past ~10M rows the
  next step is monthly partitioning.
- Activity rows are not re-sealed on key rotation: keep retired encryption
  keys at least 365 days.

## MCP server (S11) — `src/mcp/`

`POST /mcp/<project-slug>` (outside the `/api` prefix), `Authorization: Bearer
sa_…`. Stateless Streamable HTTP with JSON responses: one low-level SDK
`Server` + web-standard transport per request. `GET`/`DELETE` → 405 (no SSE
stream, no sessions), so there are no `list_changed` notifications: clients
compare `_meta.specagentify.definitionHash`.

- Access (`McpGuard`): a non-allowlisted `Origin` → 403
  (`MCP_ALLOWED_ORIGINS`); bad key → 401 with
  `WWW-Authenticate: Bearer …, resource_metadata="…/.well-known/oauth-protected-resource/mcp/<slug>"`
  (document served by S19); project not in the key's scope → 404.
- `tools/list` needs `mcp:tools:list` and shows only the tools the key may
  call (read-only = GET/HEAD/OPTIONS). 200 per page; cursors expire when
  `toolsVersion` or the key's capabilities change.
- `ToolRegistryCache` keeps each project's wire tools in memory keyed by
  `Project.toolsVersion`: **every tool write must bump it** or agents keep
  seeing the old list. Wire JSON = the S06 preview (`renderWireTool`).
- `tools/call` → `ExecutionService` (S09), mapped to MCP results: failures,
  output-schema mismatches and over-cap structured results are `isError`
  results with code, message and hint; long text is cut at
  `MCP_MAX_RESULT_CHARS` with a notice. Handler exceptions never reach the
  agent (`-32603 Internal error (request <id>)`).
- Limits (in memory, per instance): `MCP_RATE_LIMIT_PER_MINUTE` per key
  (HTTP 429, throttler `mcp`), `MCP_TOOL_RATE_LIMIT_PER_MINUTE` per key and
  tool (`RATE_LIMITED` result), 10 concurrent calls per key, 6 000 requests
  per IP per minute.
- Shutdown: Nest's `app.close()` stops accepting and waits for in-flight
  requests; calls are bounded by the project timeout.
- Why the web-standard transport: the SDK's Node wrapper loads `hono`, which
  is ESM-only and breaks Jest.

### Connecting a client

```bash
# Claude Code
claude mcp add --transport http pets http://localhost:3000/mcp/pets \
  --header "Authorization: Bearer sa_test_…"
# MCP Inspector (CLI)
npx @modelcontextprotocol/inspector --cli http://localhost:3000/mcp/pets \
  --transport http --header "Authorization: Bearer sa_test_…" --method tools/list
```

Cursor (`.cursor/mcp.json`):

```json
{
  "mcpServers": {
    "pets": {
      "url": "http://localhost:3000/mcp/pets",
      "headers": { "Authorization": "Bearer sa_test_…" }
    }
  }
}
```

A browser-based client must have its origin in `MCP_ALLOWED_ORIGINS`.

### Encryption keys

```bash
openssl rand -base64 32
```

Rotation: add a new key id to `SECRETS_ENCRYPTION_KEYS`, set
`SECRETS_ACTIVE_KID` to it, deploy; old ciphertext still opens. A re-encrypt
job (`jobs.secret-rotation`, daily in the worker) re-seals them under the
active key; once it reports no failures, remove the old key.

### Observability

All optional and off when unset: `OTEL_EXPORTER_OTLP_ENDPOINT` (traces for
HTTP, Express, Nest, Prisma; outbound calls traced by `SafeHttpClient` with
host/status only; 5xx errors recorded on the request span without bodies,
headers or query strings). Tag environment/version with
`OTEL_RESOURCE_ATTRIBUTES`. Logs (pino) are single-line and coloured via
`pino-pretty` when `NODE_ENV=development`, JSON otherwise, with `traceId` when
tracing is on, and only the status code of responses (the worker logs as
`OTEL_SERVICE_NAME=specagentify-worker` and emits a `jobs.stats` line every
minute: outbox backlog, oldest unsent message, dead letters in 24 h); auth headers, cookies,
idempotency keys, common secret fields and query strings are redacted.

## Members, invites and MFA (S18) — `src/members/`, `src/audit/`

- **Any change to memberships** goes through `lockWorkspace(tx, id)` first,
  then re-reads the caller's role with `freshRole` and applies the shared
  rules (`roleChangeBlocker`, `removalBlocker`, `canInviteRole`). Never trust
  the role resolved by the guard inside these transactions.
- **Removing or demoting someone** must call `revokeAccess` in the same
  transaction (their API keys, OAuth app grants and the invites they can no
  longer send).
- **Invite email:** `EMAIL_PROVIDER=console` (dev default) logs that an email
  went out, never the link; use the link shown in the UI. `resend` needs
  `RESEND_API_KEY`, `EMAIL_FROM` and `SECRETS_ENCRYPTION_KEYS`. Production
  defaults to `none`, so admins copy the link.
- **Supabase:** keep **email confirmation on** (sign-up and email change).
  Accepting an invite trusts the session's email.
- **MFA:** `AuthzGuard` refuses `aal1` sessions in workspaces with
  `settings.requireMfa` (`MFA_REQUIRED`). The dev bypass and API keys are
  not sessions and are not affected.
- **Purge:** the worker's scheduler purges workspaces deleted more than 30
  days ago (S3 prefix, activity, then rows). Audit rows outlive the purge.

## MCP OAuth for clients (S19) — `src/mcp-grants/`, `src/mcp/mcp.guard.ts`

Off by default (`MCP_OAUTH_ENABLED=false`). When it's off, `/mcp` accepts only
API keys and the metadata URL returns 404.

**How it works**

- Supabase's OAuth 2.1 server is the authorization server. Its token says who the person is and which client they used (`client_id`).
- Our `McpGrant` says what that client may reach: one workspace, one project, optionally a toolset, and read or read/write. It is made on the consent page `/oauth/consent`.
- The guard checks the grant, membership, role and MFA on every request.
- A token is never passed to upstream APIs.

**Rules for code**

- Agent code checks `isAgent(principal)`, never `kind === 'apiKey'`. Rate limits and concurrency use `agentKey(principal)`.
- The user API refuses any token that carries `client_id`. Don't relax this: without it, every connected client could act as its person across the whole API.
- `McpGrant` is not in `TENANT_MODELS`, the same as `ApiKey`. Scope every query by hand, except the auth lookup.
- Grant problems answer **403** (with a hint), never 401. A 401 makes the client sign in again, Supabase approves that silently after the first consent, and the client loops.

**Enabling it (per environment)**

1. Supabase dashboard → Authentication → OAuth Server: enable it.
   - Set the authorization path to `/oauth/consent`. The site URL must be the web app.
   - Enable dynamic client registration.
   - Use asymmetric JWT signing keys.
   - Locally, with Supabase CLI ≥ 2.54.11, put `[auth.oauth_server] enabled = true`, `authorization_url_path = "/oauth/consent"` and `allow_dynamic_registration = true` in `supabase/config.toml`.
2. API: set `MCP_OAUTH_ENABLED=true`, `SUPABASE_URL` (required) and `PUBLIC_API_URL`.
   - Clients check the metadata's `resource` against the URL they were given, so `PUBLIC_API_URL` must be the exact public origin.
   - If the API sits under a path prefix, the proxy must also serve `/.well-known/oauth-protected-resource/<prefix>/mcp/...` from the origin.
3. Check `GET /.well-known/oauth-protected-resource/mcp/<slug>`. It should name `<SUPABASE_URL>/auth/v1`.

**Manual check (still open: needs a live project)**

- Connect Claude Code (`claude mcp add --transport http <name> <url>`) and MCP Inspector to `/mcp/<slug>` with no key.
- Each should open the consent page. Approve read-only and confirm `tools/list` hides write tools.
- Disconnect the app under API keys → Connected apps and confirm the next call gets 403.
- Record whether tokens carry `aal2` after an MFA sign-in. If they don't, workspaces that require MFA can't use OAuth.

**Escape hatch:** after an admin revokes a grant, the person signs the app out under Account → Security, then connects it again.

## Notifications (S21) — `src/notifications/`

- **Two channels.** Alerts always show under the bell. Email is a per-person
  choice per type (`NotificationPreference`, not per workspace), with
  defaults in `notificationTypeInfo`.
- **Emit in the source's transaction.** Call
  `NotificationsService.emit(tx, event)`. Recipients come from the role
  matrix (`recipientPermission`), and an emit with nobody to tell returns 0
  instead of throwing.
- **Dedupe.** The unique `(userId, workspaceId, dedupeKey)` drops repeats.
  Choose the key to set the cadence: `<type>:<target>:<UTC hour>` gives at
  most once per hour.
- **Email.** One `notifications.alert-email.v1` job per notification. The
  handler re-checks membership, role, email preference and that the workspace
  is live right before sending, then sets `emailedAt`.
- **Scan.** The worker's `notifications.scan` runs every 15 minutes. It
  covers keys expiring in 7 days and in 1 day (skipping revoked keys and the
  old key of a rotation), and error-rate spikes (at least 20 calls in 15
  minutes with at least 25 % failing).
- **Never put upstream error text, request or response data, or secrets in a
  notification.** Templates take ids, slugs, names and counts.
  `redactSensitive` runs last as a safety net.

Adding a type:

1. Add it to `notificationTypes` and `notificationTypeInfo` in shared.
2. Add a `NotificationEvent` member and its template, recipient permission
   and dedupe key in `notification-templates.ts`.
3. Call `emit` from the source, inside its transaction, or from the scan.
4. Add an integration test that checks recipients, dedupe and that no secrets
   appear.

## AI suggestions (S15) — `src/enrichment/`

- **On or off.** On exactly when `LLM_API_KEY` is set (API and worker need the
  same `LLM_*` values) and the workspace opted in (`aiEnrichment`, Owner only).
  `aiAllowed` fails closed.
- **One job, many tools.** `enrichment.tools.v1` takes up to 300 tool ids and
  makes one model call per tool. After 15 minutes it queues the rest as a new
  operation. A retry skips finished tools.
- **Never pay twice.** `Tool.enrichedWith` (`<prompt version>|<model>`) marks a
  tool as done, also after an unusable answer. A changed definition clears it,
  and so does choosing the tool by hand. Bump `PROMPT_VERSION` when the prompt
  or the output schema changes.
- **Layers.** Values go to `Tool.enrichment`, never to `overrides`. `findGaps`
  decides what may be asked; everything that writes a field re-checks it under
  the lock.
- **Lock order.** Call `lockProject` first, then touch tools. Every path that
  writes tools does this, so they can't deadlock.
- **Versions.** Accepting bumps `Project.policyVersion` (MCP clients reload),
  not `toolsVersion` or `Tool.version`, so open import previews and editors
  stay valid.
- **Before any safety check on a new definition, call `pruneEnrichment`.**
  Otherwise AI text could hide poisoned spec text from the check.
- **Model text is untrusted.** `buildSuggestions` runs it through the same lint
  as spec text. Spec text goes to the model escaped, inside `<tool_definition>`.
- **Budget.** The sum of tokens of this UTC month's `SCHEMA_ENRICHMENT` and
  `EVAL_RUN` operations (`llm/ai-usage.service.ts`). Counters start NULL, so add to them with `COALESCE`.
- **Tests never call a provider.** Override `LLM_CLIENT`, or pass `fetch` to a
  client.

## Evaluations (S17) — `src/evals/`

- **Test what agents see.** `EvalToolsService` builds the tool list from the
  same registry, toolset filter and instructions as MCP. Change those and evals
  follow.
- **The verdict** (`scorer.ts`, pure) depends only on the tools the model chose
  and their arguments. API errors count in the metrics, never against a task.
- **Dry by default.** A valid call gets a sample built from the output schema.
  A live call needs all of: the owner's `aiLiveEvals` switch (with
  `aiEnrichment`), the starter still being allowed to call tools, and a GET,
  HEAD or OPTIONS tool that needs no confirmation and isn't forbidden. The
  switch and the role are read again before each live call.
- **Live data is not stored.** Live runs keep argument names only and no
  answer. Keep it that way: projects choose what their activity log stores.
- **Caller `eval`.** Guardrails and hooks apply; the activity log says
  "Evaluation"; error-spike alerts ignore it.
- **Retries continue.** Finished tasks are saved one by one. If the tools
  changed since the last attempt (`fingerprint`), all are done again.
- **A run's status is derived** from `finishedAt` and its operation. Don't add
  a status column.
- **Budget** is shared with AI suggestions (`AiUsage`). Cached input counts as
  a tenth.
- **Retention:** runs are deleted after 90 days, suites stay.
- **Worker modules:** import `ExecutionCoreModule`, never `ExecutionModule`.
  The latter has controllers, which the worker would serve without guards.

## Container

`apps/api/Dockerfile` builds a production image: non-root `node` user,
production dependencies only, npm/corepack removed, `HEALTHCHECK` on
`/api/health/live`, no runtime writes — run with `--read-only --cap-drop ALL`.
Run migrations as a separate release step (`prisma migrate deploy`), not on
container start. The default target is the API; `--target worker` builds the
worker (same image layers, `dist/main.worker.js`, health on `WORKER_PORT`
3002). Give the worker a stop grace period of at least 15 s so in-flight jobs
drain.

Skills: `nestjs-standards`, `prisma-postgres`. Learnings: [`.agents/repos/api/LESSONS.md`](./LESSONS.md).
