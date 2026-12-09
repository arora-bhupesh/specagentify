# Dependency and Observability Cleanup Implementation Plan

> **For agents:** Execute with `executing-plans`. Load `nestjs-standards` for
> `apps/api/**` and `typescript-standards` for any TypeScript.

**Goal:** Remove files and dependencies that do nothing, settle on one
observability stack (OpenTelemetry + pino), and make local API logs readable.

**Architecture:** OpenTelemetry stays the single telemetry pipeline (traces,
plus 5xx errors recorded on the active span). Sentry is removed. pino stays the
logger; in development it prints through `pino-pretty`, everywhere else it
stays JSON.

**Tech stack:** NestJS, nestjs-pino, OpenTelemetry Node SDK.

**Spec:** none (housekeeping). Decisions agreed in chat on 2026-12-09:

| Decision        | Choice                                                     |
| --------------- | ---------------------------------------------------------- |
| Observability   | OpenTelemetry only; remove `@sentry/node`                  |
| Logs            | `pino-pretty` in development, JSON in production and tests |
| Renovate        | Remove `renovate.json` (the app was never installed)       |
| Gemini / Cursor | Remove `GEMINI.md` and `.cursor/rules/`                    |
| Stale env files | Remove / untrack the two duplicates                        |
| Dependency doc  | Add `docs/dependencies.md` (what each package is for)      |

## Cross-package map

| Layer | Paths                                         | Responsibility                    |
| ----- | --------------------------------------------- | --------------------------------- |
| api   | `apps/api/src/telemetry.ts`, `observability/` | OTel bootstrap and shutdown       |
| api   | `apps/api/src/common/filters/`                | 5xx errors → log + span           |
| api   | `apps/api/src/common/logging/`                | pino params, dev pretty transport |
| api   | `apps/api/src/config/env.ts`, `env.example`   | drop `SENTRY_*` vars              |
| web   | `apps/web/.env.development`                   | stop tracking (local file only)   |
| db    | `packages/database/.env.example`              | delete stale duplicate            |
| root  | `renovate.json`, `GEMINI.md`, `.cursor/`      | delete                            |
| docs  | `docs/security/`, `.agents/repos/`, root docs | keep docs in line with the code   |

## Global constraints

- Logs and spans must keep the existing redaction: no auth headers, cookies,
  idempotency keys, secret fields or query strings (`REDACT_PATHS`,
  `pathOnly`, `SafeHttpClient` span attributes are unchanged).
- `recordException` on a span must not add request bodies or headers.
- Telemetry stays a no-op when `OTEL_EXPORTER_OTLP_ENDPOINT` is unset.
- Historical files under `docs/agents/plans/` and `docs/agents/specs/` are not
  edited; they describe what was true when written.

---

### Task 1: Remove Sentry, record 5xx errors on the OTel span

**Files:**

- Delete: `apps/api/src/observability/sentry.ts`
- Delete: `apps/api/src/observability/sentry.spec.ts`
- Modify: `apps/api/src/telemetry.ts` — drop `initSentry` import and call,
  drop `SENTRY_DSN` from the header comment; mention
  `OTEL_RESOURCE_ATTRIBUTES` (e.g.
  `deployment.environment.name=production,service.version=1.2.3`) for
  environment/version tagging instead.
- Modify: `apps/api/src/observability/observability.module.ts` — shutdown only
  awaits `shutdownTelemetry()`.
- Modify: `apps/api/src/common/filters/http-exception.filter.ts` — replace
  `captureException(...)` with:
  ```ts
  const span = trace.getActiveSpan();
  span?.recordException(exception instanceof Error ? exception : String(exception));
  span?.setStatus({ code: SpanStatusCode.ERROR });
  ```
  and change the doc comment to "(logged + recorded on the trace)".
- Modify: `apps/api/src/config/env.ts` — remove `SENTRY_DSN`,
  `SENTRY_ENVIRONMENT`.
- Modify: `apps/api/src/config/env.spec.ts:46-48` — use
  `OTEL_EXPORTER_OTLP_ENDPOINT: '  '` as the blank-optional example instead of
  `SENTRY_DSN`.
- Modify: `apps/api/env.example` — remove `SENTRY_DSN=`,
  `SENTRY_ENVIRONMENT=`.
- Test: add cases to `apps/api/src/common/filters/http-exception.filter.spec.ts`:
  with `jest.spyOn(trace, 'getActiveSpan')` returning a fake span, a thrown
  `Error` produces a 500 response, `recordException` is called once and
  `setStatus` gets `SpanStatusCode.ERROR`; a 404 calls neither.
- Run: `pnpm --filter @specagentify/api remove @sentry/node`

**Verification:**

- [ ] `git grep -n -i sentry -- apps/ packages/` returns nothing
- [ ] `pnpm turbo run typecheck lint test --filter=@specagentify/api` passes

### Task 2: Readable logs in development

**Files:**

- Modify: `apps/api/src/common/logging/logger.config.ts` —
  `buildLoggerParams({ level, pretty })`; when `pretty` is true add
  `transport: { target: 'pino-pretty', options: { singleLine: true, translateTime: 'SYS:HH:MM:ss', ignore: 'pid,hostname' } }`.
- Modify: `apps/api/src/app.module.ts:29-33` — pass
  `pretty: config.get('NODE_ENV', { infer: true }) === 'development'`
  (tests run with `NODE_ENV=test`, so they keep JSON and no worker thread).
- Modify: `apps/api/src/common/logging/logger.config.spec.ts` — update the
  `buildLoggerParams` call; add a case: `pretty: true` sets
  `transport.target === 'pino-pretty'`, `pretty: false` sets no transport.
- Run: `pnpm --filter @specagentify/api add -D pino-pretty`

**Verification:**

- [ ] `pnpm --filter @specagentify/api test` passes
- [ ] `pnpm db:up && pnpm --filter @specagentify/api dev`: a request to
      `/api/workspaces` (any non-health route; `/api/health/*` is excluded
      from request logs) logs one coloured line, not JSON;
      redacted fields still show `[redacted]`
- [ ] Production image keeps JSON (`NODE_ENV=production` in
      `apps/api/Dockerfile:37`; `pino-pretty` is a devDependency and is never
      loaded there)

### Task 3: Remove Renovate config

**Files:**

- Delete: `renovate.json`
- Modify: `apps/api/Dockerfile:2`, `apps/web/Dockerfile:2` — drop the
  "Renovate keeps it current (renovate.json)" sentence, keep "Pinned by
  digest".
- Modify: `.agents/repos/root/SETUP.md:85-86` — drop the Renovate sentence.
- Modify: `docs/security/security-checklist.md` SEC-SUPPLY-06 — status
  `planned`, evidence "— (renovate.json removed: app never installed; enable
  Dependabot security updates or install Renovate)".

**Verification:**

- [ ] `git grep -n -i renovate -- ':!docs/agents'` returns nothing

### Task 4: Remove stale env files

**Files:**

- Delete: `packages/database/.env.example` (wrong port 5432; the documented
  file is `packages/database/env.example` with 55432).
- Untrack: `git rm --cached apps/web/.env.development` (local copy stays;
  docs already say to copy it from `env.development.example`).
- Modify: `.gitignore` — add `.env.development` next to `.env.local`.

**Verification:**

- [ ] `git ls-files | grep -E '(^|/)\.env'` lists nothing
- [ ] `git status` does not show `apps/web/.env.development` as untracked

### Task 5: Remove Gemini CLI and Cursor entrypoints

**Files:**

- Delete: `GEMINI.md`, `.cursor/rules/agents-gateway.mdc`
- Modify: `AGENTS.md:9` — "Instructions are for **Claude Code**." (and any
  other Cursor/Gemini wording in the intro).
- Modify: `CLAUDE.md:5` — drop "the same entrypoint as Cursor and Gemini CLI".
- Modify: `.dockerignore:10` — remove `.cursor`.

**Verification:**

- [ ] `git grep -n -i -E 'gemini|\.cursor' -- ':!docs/agents'` returns nothing

### Task 6: Update security and setup docs for the Sentry removal

**Files:**

- Modify: `.agents/repos/api/SETUP.md:80-84` — Observability paragraph:
  OTel traces + 5xx errors on spans; no `SENTRY_DSN`; logs pretty in
  development, JSON otherwise.
- Modify: `docs/security/secrets.md:27` — remove the `SENTRY_DSN` row.
- Modify: `docs/security/security-checklist.md` SEC-DATA-06 — reword to
  "Errors recorded on OTel spans only (no request bodies, headers or query
  strings)"; evidence `apps/api/src/common/filters/http-exception.filter.ts`.
- Modify: `docs/security/threat-model.md:38` — `Obs["OTel collector"]`.

**Verification:**

- [ ] `git grep -n -i sentry -- ':!docs/agents'` returns nothing

### Task 7: Dependency inventory

**Files:**

- Create: `docs/dependencies.md` — one table per workspace package (`root`,
  `apps/api`, `apps/web`, `packages/shared`, `packages/database`,
  `packages/tool-engine`): package, runtime/dev, what it does, where it is used
  (file or config). Call out the ones that look unused but are required
  indirectly (`reflect-metadata`, `pino-http`, `@testing-library/dom`,
  `postcss`, `@types/*`).
- Modify: `README.md` — link to it.

**Verification:**

- [ ] Every entry in each `package.json` `dependencies` / `devDependencies`
      appears in the doc (script check: list names from each `package.json`
      and `grep -F` them in `docs/dependencies.md`)

### Task 8: Full check and PR

- [ ] `pnpm install --frozen-lockfile` succeeds (lockfile committed)
- [ ] `pnpm format:check`
- [ ] `pnpm turbo run typecheck lint test build`
- [ ] `pnpm db:up && pnpm test:integration`
- [ ] `verification-before-completion` → `agent-quality-gate`
- [ ] One commit per task, then push `chore/deps-observability-cleanup` and
      open a PR against `main`

## Out of scope

- Replacing Jest with Vitest in `apps/api` (would remove `jest`, `ts-jest`,
  `@types/jest` but needs SWC for Nest decorators; separate change).
- Adding user/workspace ids to log lines or spans.
- Container image scanning in a release workflow.
