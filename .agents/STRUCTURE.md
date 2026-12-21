# Product structure — specagentify

**Status:** Monorepo scaffolded (`apps/`, `packages/` on disk).

## Workspace packages

| Directory               | npm name                    | Role                                  |
| ----------------------- | --------------------------- | ------------------------------------- |
| `apps/web/`             | `@specagentify/web`         | React/Vite SPA                        |
| `apps/api/`             | `@specagentify/api`         | NestJS HTTP API + background worker   |
| `packages/shared/`      | `@specagentify/shared`      | Types, Zod, constants                 |
| `packages/database/`    | `@specagentify/database`    | Prisma schema + client                |
| `packages/tool-engine/` | `@specagentify/tool-engine` | OpenAPI → MCP tool definitions (pure) |

## Target tree

```text
specagentify/
├── apps/
│   ├── api/src/          # Nest modules (main.ts = API, main.worker.ts = worker)
│   └── web/src/          # React SPA
├── packages/
│   ├── database/prisma/  # schema + migrations
│   ├── shared/src/       # wire contracts
│   └── tool-engine/src/  # OpenAPI → MCP tool definitions (pure)
├── docs/agents/          # specs + plans (workflows)
├── docs/images/          # README banner + screenshots
├── docs/security/        # living security docs (checklist, threat model, secrets)
├── infra/
│   ├── caddy/            # production reverse proxy (Caddyfile)
│   ├── deploy/           # production env example (→ .env.deploy, gitignored)
│   └── localstack/       # local S3 bucket init
├── docker-compose.yml    # local Postgres + LocalStack + RabbitMQ
├── docker-compose.prod.yml # production app tier: migrate, api, worker, web, proxy
└── .agents/              # agent skills + LESSONS
```

## Boundaries

- **HTTP only** between `apps/web` and `apps/api`.
- **Only the worker touches RabbitMQ.** The API hands work over through outbox
  rows in its own transaction (D16); `src/messaging/` is the only place broker
  libraries are imported (ESLint).
- **Web** may depend on `@specagentify/shared` only—not database or Nest code.
- **API** may depend on `@specagentify/shared` and `@specagentify/database`.
- **Contracts** for both clients live in `packages/shared`.
- **`packages/tool-engine` is pure:** no I/O (no fetching, no `$ref`
  resolution, no clock/randomness), no Nest, no Prisma, no `apps/*` imports.
  It takes an already-dereferenced OpenAPI document and returns data.
  Consumers: `apps/api` only (import S05, management S06, execution S09, MCP
  server S11, enrichment S15). Web must not import it.

## Tool engine (S03)

- **Spec:** [`docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md`](../docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md)
  (`TOOL_DEFINITION_SPEC_VERSION = '2.0.0'`).
- **Entry points** (`packages/tool-engine/src/index.ts`): `generateTools`
  (OpenAPI → tools + diagnostics), `buildHttpRequest` (MCP args → HTTP request
  via `argMap`), `resolveEffectiveTool` (generated ⊕ enrichment ⊕ overrides),
  `renderWireTool` / `shapeOutput` / `definitionHash`, `lintTool` /
  `lintProject`, `toWireName`.
- **Invariants:** deterministic output; every MCP argument is in exactly one
  `argMap` binding; imported text is sanitised and untrusted; limits produce
  diagnostics, not crashes. Spec-derived keys `__proto__` / `constructor` /
  `prototype` are never copied.
- **Format:** CommonJS (like `shared`) so the Nest API and Jest can `require` it.

## Tenancy and authorization (S02)

- **Workspace is the tenant.** Every tenant-owned row has `workspaceId`;
  personal workspace provisioned on first sign-in; roles Owner / Admin /
  Editor / Viewer.
- **Matrix:** `packages/shared/src/authz/permissions.ts` (API enforces, web
  disables controls with the same reasons).
- **API:** `apps/api/src/authz/` (decorators, `AuthzGuard`, route inventory),
  `apps/api/src/workspaces/` (session, provisioning, workspace resolution),
  `apps/api/src/prisma/tenant-guard.extension.ts` (unscoped queries throw),
  `apps/api/src/projects/` (`ProjectAccessService` — the entry point for
  project-owned data; environments feed the egress allowlist).
- **Web:** `apps/web/src/features/workspaces/` (`WorkspaceProvider`,
  `usePermission`), `apps/web/src/features/shell/` (app shell, ⌘K),
  `apps/web/src/components/` (design system).

## Background jobs (S04)

- **Two processes, one codebase:** `apps/api/src/main.ts` (HTTP) and
  `apps/api/src/main.worker.ts` (`WorkerModule`: outbox relay, job consumers,
  scheduler; HTTP only for `/api/health/*`).
- **API side:** `apps/api/src/jobs/` — `OutboxService.enqueue(tx, …)`,
  `OperationLifecycleService` (conditional transitions), Operations API in
  `jobs/operations/`.
- **Worker side:** `apps/api/src/messaging/` (connection, topology, publisher,
  consumer) and `jobs/` (`OutboxRelay`, `JobRunner`, `ReaperService`,
  `RetentionService`, `SchedulerService`, `WorkerLifecycle`).
- **Web:** `apps/web/src/features/operations/` (list, detail, retry, cancel,
  requeue).
- Design: [`docs/agents/plans/2026-12-09-s04-jobs-and-operations.md`](../docs/agents/plans/2026-12-09-s04-jobs-and-operations.md).

## OpenAPI import (S05)

- **API:** `apps/api/src/imports/` — `spec-parse.ts` (pure parsing/hardening,
  internal-only `$ref`s), `import-plan.ts` (pure diff + naming), preview and
  commit request (`ImportsService`), worker apply (`ImportCommitService`,
  `ImportJobsModule` registered in `main.worker.ts`).
- **Data:** `Tool` (base ⊕ enrichment ⊕ overrides, D9), `ImportPreview`,
  `SpecImport`, `Project.toolsVersion`; specs in S3, never Postgres.
- **Web:** `apps/web/src/features/import/` (Source → Review → Done) under the
  project's Import tab.

## Tool management (S06)

- **API:** `apps/api/src/tools/` — `effective.ts` (effective + wire rendering,
  shared with S11), `manual-tool.ts` (builder → OpenAPI → tool-engine),
  `ToolsService`.
- **Web:** `apps/web/src/features/tools/` — list with filters and bulk bar,
  detail tabs (Overview / Schema / Edit), manual tool builder.

## Upstream credentials (S07)

- **API:** `apps/api/src/upstream-auth/` — sealed profiles, `credentials.ts`
  (pure precedence + request values), `AuthResolver` (exported for S09).
  Rotation: `apps/api/src/jobs/secret-rotation.service.ts`.
- **OAuth2 (S08):** `apps/api/src/upstream-auth/oauth/` — pure protocol
  helpers, `OAuthTokenService` (cache, lease, refresh), sign-in
  (`OAuthConnectionService`), proactive refresh (worker). Shared schemas in
  `packages/shared/src/upstream-auth/oauth.schema.ts`.
- **Web:** `apps/web/src/features/upstream-auth/` (project Credentials tab;
  `/oauth/callback` finishes provider sign-ins).

## Agent API keys (S10)

- **API:** `apps/api/src/api-keys/` — `key-format.ts` (format, checksum,
  HMAC), `ApiKeyAuthService` + `ApiKeyGuard` / `@ApiKeyAuth()` /
  `@CurrentApiKey()` (exported for S11), `ApiKeysService` (management).
- **Web:** `apps/web/src/features/api-keys/` (create, show-once, rotate,
  revoke).

## AI suggestions (S15)

- **API:** `apps/api/src/enrichment/`:
  - `llm/` (the `LLM_CLIENT` port, Anthropic and OpenAI clients, prices);
  - pure units `layer.ts` (gaps, AI layer, pruning), `prompt.ts`,
    `suggestions.ts`;
  - `EnrichmentStarter` (opt-in, budget, queueing; used by the import),
    `EnrichmentService` (routes), `EnrichToolsHandler` (worker).
- **Shared:** `packages/shared/src/enrichment/enrichment.schema.ts`.
- **Web:** `apps/web/src/features/enrichment/` (Suggestions tab, tool page
  section, run dialog); the opt-in is on workspace settings.

## Evaluations (S17)

- **API:** `apps/api/src/evals/`:
  - pure units `scorer.ts` (verdict), `sample.ts` (made-up answers),
    `eval-tool.ts`, `starter-tasks.ts`;
  - `EvalsService` (routes), `EvalToolsService` (what the agent sees);
  - `EvalRunHandler` and `StarterTasksHandler` (worker).
- **Shared:** `packages/shared/src/evals/` (schemas, metrics, comparison).
- **Web:** `apps/web/src/features/evals/` (Evals tab: suites, editor, runs,
  comparison); the live switch is on workspace settings.

## Notifications (S21)

- **API:** `apps/api/src/notifications/`:
  - `NotificationsService.emit(tx, event)` and `notification-templates.ts`
    (recipients, content, dedupe);
  - `NotificationScanService` (expiring keys, error spikes; run by the
    scheduler);
  - `NotificationEmailHandler` (worker);
  - inbox and preference routes.
- **Shared:** `packages/shared/src/notifications/notification.schema.ts`.
- **Web:** `apps/web/src/features/notifications/`:
  - the bell in the sidebar;
  - `/account/notifications`.

  `WorkspaceProvider` honours `?workspace=<id>`, which alert emails use.

## MCP OAuth for clients (S19)

- **API:** `apps/api/src/mcp-grants/` (`McpGrantsService.authenticate()` for
  the guard, `/mcp-grants` management), `apps/api/src/mcp/mcp.guard.ts` (API
  key or OAuth token), `apps/api/src/mcp/protected-resource.controller.ts`
  (RFC 9728), `apps/api/src/mcp/oauth-resource.ts`;
  `JwtVerifierService.verifyAgentToken`; `AgentPrincipal` / `isAgent` /
  `agentKey` in `apps/api/src/auth/principal.ts`.
- **Shared:** `packages/shared/src/mcp-grants/mcp-grant.schema.ts`.
- **Web:** `apps/web/src/features/connected-apps/` (`/oauth/consent`, the
  Connected apps section on the API keys page, "Apps signed in with your
  account" on Account → Security).

## Tool execution (S09)

- **API:** `apps/api/src/execution/` — `ExecutionService.execute()` (exported
  for S11; returns results, throws only for not found/forbidden), pure units
  `schema-validator.ts`, `environment.ts`, `credential-merge.ts`,
  `response-parser.ts`, `resilience.ts`, plus `InvocationRecorder`
  (`ToolInvocation` rows). Redaction helpers: `apps/api/src/common/redaction.ts`.
- **Web:** `apps/web/src/features/tools/try-it.tsx` (tool detail "Try it" tab).

## Activity log (S12)

- **API:** `apps/api/src/activity/` — `ActivityController`/`ActivityService`
  (list, detail, export, stats), `activity-csv.ts`; payload redaction in
  `common/redaction.ts` (`redactPayload`), storage in
  `execution/invocation-recorder.service.ts`, retention in
  `jobs/retention.service.ts`.
- **Web:** `apps/web/src/features/activity/` (workspace page + project tab,
  filters in the URL, detail dialog with replay into Try it); settings in
  `features/projects/general-settings-form.tsx`.

## MCP server (S11)

- **API:** `apps/api/src/mcp/` — `McpController` (`POST /mcp/:projectSlug`,
  outside `/api`), `McpGuard` (origin → key → project scope), `McpService`
  (per-request SDK `Server`, `tools/list` + `tools/call`),
  `ToolRegistryCache` (wire tools per `toolsVersion`), pure
  `call-result.mapper.ts`, `instructions.builder.ts`, `rate-limiter.ts`,
  `mcp-throttle.ts` (per-key throttler). Wire schemas are made client-safe
  by tool-engine `wireSafeSchema`.

## Onboarding, connect and dashboard (S16)

- **API:** `apps/api/src/dashboard/` (`GET /dashboard`: checklist +
  attention counts; completion latched in `Workspace.onboardingCompletedAt`),
  `apps/api/src/demo/` (public stateless demo bookshop upstream + its
  OpenAPI document, `POST /onboarding/demo-project`),
  `apps/api/src/mcp/mcp-self-test.*` (`POST /projects/:slug/mcp/test`).
- **Shared:** `packages/shared/src/dashboard/`, `packages/shared/src/mcp/`.
- **Web:** `apps/web/src/features/dashboard/` (home page, checklist, calls
  chart), `apps/web/src/features/connect/` (`/connect` + project Connect tab;
  per-client config generators in `client-configs.ts`),
  `components/ui/tabs.tsx`. `VITE_PUBLIC_API_URL` builds MCP URLs.

## Toolsets (S20)

- **API:** `apps/api/src/toolsets/` (CRUD + `POST /projects/:slug/toolsets/preview`
  under `/projects/:slug/toolsets`), `apps/api/src/mcp/toolset-scope.ts`
  (members served per request over the project registry; no second cache),
  toolset routes `POST /mcp/:projectSlug/:toolsetSlug` in `mcp.controller.ts`.
  Key scope: `ApiKeyProject.toolsetScoped` + `ApiKeyToolset` (fail closed).
- **Shared:** `packages/shared/src/toolsets/` (schemas, limits, linear
  `globMatch`, `resolveMembers`, used by API and preview alike).
- **Web:** `apps/web/src/features/toolsets/` (project Toolsets tab, builder
  with live preview); per-project toolset choice in the API key dialog and
  on the Connect page.

## Policies (S13)

- **API:** `apps/api/src/policies/` (CRUD under `/policies`, simulator
  `POST /projects/:slug/policies/preview`). `policy-resolver.ts` is pure:
  ordering, the greedy text budget, and guardrail evaluation. Guidance is
  rendered into the cached MCP registry (keyed by `toolsVersion` and
  `Project.policyVersion`, which every policy write bumps). Guardrails are read
  per call in `ExecutionService` (every caller but a person's console call)
  and fail closed when a stored rule can't be read.
- **Shared:** `packages/shared/src/policies/` (schemas, limits, shape rules,
  `renderPolicyLine`).
- **Web:** `apps/web/src/features/policies/` (workspace Policies page, the
  project Policies tab with "what the agent sees" and the call simulator, and
  a Policies section on the tool overview).

## Hooks (S14)

- **API:** `apps/api/src/hooks/` (CRUD under `/hooks`, `POST /hooks/dry-run`
  with no DB access). `engine/engine.ts` is pure: selection and order
  (workspace → project → tool, then priority), one runner per phase, the 50 ms
  budget, error templates. Steps are typed (no expressions or user code);
  paths go through `parsePath` in shared, which refuses prototype keys.
  `ExecutionService` loads hooks per call and fails closed on unreadable rows:
  argument steps run after validation, header/query steps before credentials
  (credentials always win), response steps on 2xx JSON before shaping, error
  steps on upstream failures (`retry` only for idempotent tools). While
  response hooks apply, the MCP registry and the tool page publish the tool's
  `overrides.hookedOutputSchema` or no output schema (`publishedTool`). Hook
  writes bump `Project.policyVersion`.
- **Shared:** `packages/shared/src/hooks/` (step schemas and limits, `path.ts`,
  `inferJsonSchema`).
- **Web:** `apps/web/src/features/hooks/` (workspace Hooks page, project Hooks
  tab, the step builder with JSON mode and dry run, and a Hooks section on the
  tool overview that derives the output schema from a sample).

## Members, MFA and audit (S18)

- **API:** `apps/api/src/members/` (members and invites under
  `/workspaces/:id/…`, `POST /invites/lookup|accept` with the token in the
  body). Every membership change locks the workspace row first
  (`workspace-lock.ts`) and re-reads the caller's role; the rules are shared
  (`packages/shared/src/members/member-rules.ts`). Removing or demoting a
  member revokes their API keys and invites in the same transaction. Invite
  tokens are stored as SHA-256 only; email goes through the outbox
  (`notifications.email.v1`, input is the invite id only) with console or
  Resend senders. `AuthzGuard` refuses `aal1` sessions with `MFA_REQUIRED`
  when the workspace requires MFA (`WorkspaceResolver.requiresMfa`, fails
  closed). `apps/api/src/audit/audit-query.service.ts` reads the audit log
  (list, CSV, the caller's security events); `workspaces/` adds team
  workspace create, JSON export (explicit selects, no secrets) and
  type-to-confirm delete; `jobs/workspace-purge.service.ts` purges deleted
  workspaces after 30 days (S3 prefix, activity, rows; audit rows stay).
- **Shared:** `packages/shared/src/members/` (schemas, rules, `maskEmail`).
- **Web:** `apps/web/src/features/members/` (Members page and invite dialog,
  `/invite` accept page outside the shell, audit log, account security with
  Supabase TOTP, the MFA gate in the shell, create-workspace dialog); the
  workspace settings page has the MFA switch and the export/delete card.

## Deployment (S22)

- `docker-compose.prod.yml` runs the app tier only; Postgres, RabbitMQ (amqps),
  S3 and Supabase are managed and configured in `.env.deploy`.
- Image targets: `apps/api/Dockerfile` → `migrate` (one-shot
  `prisma migrate deploy`, from the builder stage), `worker`, `api` (last stage,
  default); `apps/web/Dockerfile` → nginx on `:8080`.
- `infra/caddy/Caddyfile` is the only published entry point. Its `@api`
  matcher must list every path the API serves outside the SPA: keep it in step
  with the global prefix exclusions in `apps/api/src/configure-app.ts`, and use
  `/x/*` matchers (a bare `/api` prefix would catch the SPA's `/api-keys`).
- Every service runs `read_only` with a `/tmp` tmpfs and `no-new-privileges`.

## Cross-package dependencies

| Consumer               | Producer               | Notes                                        |
| ---------------------- | ---------------------- | -------------------------------------------- |
| `apps/web`             | `packages/shared`      | Shared types and validation                  |
| `apps/web`             | `apps/api`             | HTTP `/api/*` (dev proxy in Vite)            |
| `apps/api`             | `packages/shared`      | DTOs / version constants                     |
| `apps/api`             | `packages/database`    | Prisma client                                |
| `apps/api` (worker)    | RabbitMQ               | `amqplib` via `src/messaging/` only          |
| `apps/api`             | `packages/tool-engine` | Tool generation, naming, lint (imports, S05) |
| `packages/tool-engine` | —                      | Pure; Node built-ins only (`node:crypto`)    |
| `packages/database`    | —                      | Prisma only                                  |

When a field or route changes on the API, update **shared + api + web** together
or document deferral in [`.agents/repos/shared/LESSONS.md`](repos/shared/LESSONS.md).

## Agent documentation

| Concern               | Doc                                                      |
| --------------------- | -------------------------------------------------------- |
| Skill catalog         | [`.agents/skills/README.md`](skills/README.md)           |
| Task routing          | Root [`AGENTS.md`](../AGENTS.md)                         |
| Root / monorepo setup | [`.agents/repos/root/SETUP.md`](repos/root/SETUP.md)     |
| Web                   | [`.agents/repos/web/SETUP.md`](repos/web/SETUP.md)       |
| API                   | [`.agents/repos/api/SETUP.md`](repos/api/SETUP.md)       |
| Shared                | [`.agents/repos/shared/SETUP.md`](repos/shared/SETUP.md) |
