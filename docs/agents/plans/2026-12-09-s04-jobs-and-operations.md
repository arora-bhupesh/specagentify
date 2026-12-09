# S04: RabbitMQ jobs, outbox, worker, scheduler & Operations ledger (rev 2)

## Context

S01–S03 are merged (PRs #1–#3, plus the cleanup in #4 and #5). The next story in
`.claude/plans/README.md` is **S04**
(`.claude/plans/stories/s04-jobs-and-operations-ledger.md`). Its normative
design is `.claude/plans/04-reliability-and-operations.md`.

S04 gives S05, S08, S12, S15 and S21 an async backbone:

- a transactional outbox, so no dual writes (D16);
- RabbitMQ with retries and dead-lettering;
- a separate worker process;
- an advisory-lock scheduler;
- an `Operation` ledger with an API and a UI.

It fixes W10, W15, W16 and W17 from the legacy system.

**Rev 2** came from two independent reviews, one for correctness and edge
cases, one for simplicity. Rev 1 had four real bugs:

- retries routed to `sa.jobs.retry` with tier keys never returned;
- unroutable publishes were marked "sent";
- the takeover rule could run a job twice;
- the relay held row locks while waiting on the broker.

The fixes below also cut 3 queues, an exchange, about 6 env vars, two web
dependencies, the heartbeat file and the telemetry refactor.

Delivery: the whole story on one branch, with **checkpoints after Phase B
(backend) and Phase C (UI)**. Per the story README I won't commit or push.

## Deviations from the story / 04 doc (please confirm)

1. **Retries are delayed outbox rows, not TTL retry queues.**
   - On a retryable error the runner commits, in one transaction: `Operation` back to `QUEUED` with `attempt+1`, plus an outbox row with `availableAt = now + tier(10s/1m/10m) + jitter`, or `Retry-After` when given.
   - 04 chose TTL+DLX only to avoid broker plugins. This avoids them too, stays atomic with the DB, and removes the routing-key trap.
   - It also removes broker-internal at-most-once hops, 3 queues and `sa.jobs.retry`.
2. **The API process never connects to RabbitMQ.** It only writes outbox rows.
   - Broker readiness lives on the worker's `/api/health/ready`.
   - Existing integration tests and API availability don't depend on the broker. 04 §6 listed the broker under API readiness.
3. **Scheduled maintenance runs inline in the scheduler tick, under the advisory lock, instead of as queued jobs.** This covers the retention sweep and the stuck-operation reaper.
   - System jobs have no workspace and so no `Operation` row. Queuing them would need a second, operation-less runner path. Inline needs none.
   - The `sa.maintenance` queue is still declared for S08.
   - Because there are no queued system jobs, no `dedupeKey` column is needed.
4. **Topology routes by queue name.**
   - `sa.jobs` is a direct exchange, bound with `import`, `enrichment`, `maintenance` and `notifications`.
   - The job name travels in the AMQP `type` property. 04 wrote `import.*` on a direct exchange, which doesn't route.
5. **Metrics are a structured `jobs.stats` log per tick** (outbox backlog, oldest unsent age, dead-lettered in 24 h, queue depth from the worker). The OTel metric exporter waits until there's a collector to send to.
6. **Deferred and named:**
   - notification on exhaustion (S21);
   - fan-out backpressure (no fan-out until S15);
   - the "migrations applied" readiness check.

## Phase 0: branch + repo plan doc

- `git fetch origin && git switch -c feat/s04-rabbitmq-jobs-and-operations origin/main` (at `da1acd9`).
- Save this plan as `docs/agents/plans/2026-12-09-s04-jobs-and-operations.md`.
- Load skills: `executing-plans`, `nestjs-standards`, `prisma-postgres`, `react-standards`, `turborepo-monorepo`, `typescript-standards`.

## Phase A: infra, schema, messaging core

- **Compose:** `rabbitmq:4-management-alpine` on 5672 and 15672, user `specagentify/specagentify`, healthcheck `rabbitmq-diagnostics -q ping`, a volume.
  - Update the ports table in `.agents/repos/root/SETUP.md` and add to `apps/api/env.example`.
- **Env** in `apps/api/src/config/env.ts`, following the existing helper and `fail()` patterns:
  - `RABBITMQ_URL`, required in the worker. Production must use `amqps://`.
  - `RABBITMQ_QUEUE_TYPE` (`classic|quorum`).
  - `OPERATIONS_RETENTION_DAYS` (90).
  - `WORKER_PORT` (3002, health only).

  Prefetch values (import 2, enrichment 4, maintenance 5, notifications 5), the poll interval and the lease length are constants, injectable in tests.

- **Prisma** (`schema.prisma` + migration `…_s04_jobs_operations`; re-export from `packages/database/src/index.ts`):
  - `Operation` keeps the story's fields, with these changes:
    - `attempt` replaces `attempts` and is the current generation;
    - adds `heartbeatAt` and `deadLetteredAt`;
    - FK `workspaceId → Workspace` cascades;
    - single-column FK `projectId → Project` `SetNull`, because projects are hard-deleted after the trash;
    - `parentId` is an indexed column with no FK;
    - enums are as in the story.
  - `OutboxMessage`: story fields + `lockedUntil`. Hand-written partial index `WHERE "sentAt" IS NULL`.
  - `ProcessedMessage(key)`: the key is `${operationId}:${step}`, so retries don't re-run side effects.
  - No DB CHECK on JSON size. `jsonb::text` measures differently from JS, so the cap is enforced in the single write path instead (below).
- **`apps/api/src/messaging/`:**
  - `connection.ts`: one `amqp-connection-manager` connection per process.
  - `topology.ts`:
    - exchanges: `sa.jobs` (direct) and `sa.jobs.dlx` (fanout);
    - work queues: 4, each with DLX `sa.jobs.dlx`;
    - `sa.dead`: 14-day TTL, giving **5 queues** in total;
    - asserted in the channel setup, so it runs on every reconnect.
  - `message-bus.ts`: the interface.
  - `amqp-message-bus.ts`: confirm channel, **`mandatory: true`**. A `basic.return` or a publish timeout means failure and triggers topology re-assertion.
  - `in-memory-message-bus.ts`.
  - `contracts/`: versioned Zod job contracts, API-only. The web never needs them.
- **ESLint** (`eslint.config.mjs`): `no-restricted-imports`.
  - `amqplib` and `amqp-connection-manager` are allowed only under `apps/api/src/messaging/**`.
  - `amqp-message-bus` is allowed only in `jobs/outbox-relay.service.ts` (acceptance criterion).
- **Unit tests:** topology (5 queues, DLX args), in-memory bus, env rules.

## Phase B: outbox, relay, runner, scheduler, worker, Operations API → checkpoint 1

**Outbox** (`apps/api/src/jobs/outbox.service.ts`)

- `enqueue(tx: Prisma.TransactionClient, type, payload, { operation })`. The required `tx` enforces D16 at the type level.
- Validates against the contract. Enforces a 16 KB byte cap (`Buffer.byteLength(JSON.stringify())`) on `input`/`output`; `progress` is `{done,total}` and `summary` is at most 200 chars.
- Stores `traceparent` and `correlation-id` (the request id) in headers. The payload is `{ operationId, workspaceId, attempt }`.

**Relay** (`outbox-relay.service.ts`, worker only)

- Claims a batch with one short `$queryRaw`:

  ```sql
  UPDATE … SET "lockedUntil" = now() + 30s, attempts = attempts + 1
  WHERE id IN (SELECT … WHERE "sentAt" IS NULL AND "availableAt" <= now()
               AND ("lockedUntil" IS NULL OR "lockedUntil" < now())
               FOR UPDATE SKIP LOCKED LIMIT n)
  RETURNING *
  ```

- Publishes **outside any transaction**. The message-id is the row id; headers carry `x-attempt` and `x-workspace-id`. Then it sets `sentAt`.
- While the broker is down there's global backoff, so rows stay unclaimed instead of each one failing. A crash after publish but before `sentAt` gives a duplicate, which the runner absorbs.

**Runner** (`job-runner.service.ts`)

- `@JobHandler('<type>')` handlers are found via `DiscoveryService`. Consumers start **only for queues that have handlers**.
- Per message:
  1. Validate the payload. If it's malformed: `nack(requeue=false)`, which sends it to `sa.dead`, and log.
  2. Load the `Operation` by `{id, workspaceId}`. If it's missing (purged) or terminal, ack and skip.
  3. If `attempt ≠ x-attempt`, it's a stale message: ack and skip.
  4. Conditional `QUEUED→RUNNING WHERE attempt = n`. If no row matches (status `RUNNING`, meaning a duplicate or a redelivery while another run is alive), ack and skip. There's no takeover. The reaper recovers dead runs.
  5. Check DB max attempts **before** calling the handler, so classic queues are covered as well as quorum.
- While the handler runs, the runner refreshes `heartbeatAt` every 30 s.
- The handler context provides `throwIfCancelled()`, `setProgress()`, `once(step, fn)` and the operation.
- On success: conditional `RUNNING→SUCCEEDED`, `durationMs`, then ack. The ack comes after the commit.

**Errors** (`retry-policy.ts` + `errors.ts`)

- Classes: `RetryableJobError(retryAfterMs?)` / `NonRetryableJobError`.
  - **Retryable:** Prisma connection errors and P2028, network errors, 5xx, 429.
  - **Non-retryable:** Zod errors, SQLSTATE `23514`, 4xx.
- Retryable with attempts left: deviation 1.
- Non-retryable, or exhausted: `FAILED` + `deadLetteredAt` (when exhausted), then `nack(requeue=false)`. That routes through the DLX to `sa.dead`. The broker copy is best-effort and the DB is the source of truth.
- `errorMessage`: `errorCode` plus a curated message. Unknown errors store generic text and the details go only to logs. URL query strings and credentials are stripped, and the message is truncated by code point to 4 KB.

**Scheduler** (`scheduler.service.ts`, `@nestjs/schedule`)

- Every tick runs in a transaction that first takes `pg_try_advisory_xact_lock(key)` **on that same tx**. The key is derived from the DB schema, so parallel test schemas don't contend.
  - **Reaper** (every minute):
    - `RUNNING` with `heartbeatAt` older than the lease (2 min): bump `attempt` and re-enqueue, or `FAILED` once max attempts is reached.
    - `QUEUED` with no unsent outbox row, older than 15 min (message lost): bump `attempt` and re-enqueue.

    Selection is cross-tenant via `$queryRaw`, because the tenant guard is intentionally model-only. Each update is workspace-scoped.

  - **Retention** (daily cron): batched raw `DELETE`s, each batch in its own transaction, of:
    - terminal operations older than `OPERATIONS_RETENTION_DAYS` (by `finishedAt`);
    - sent outbox rows older than 7 d;
    - `ProcessedMessage` rows older than 14 d.

    It also calls `IdempotencyService.purgeExpired()`. A missed day is harmless because the next run catches up.

  - Logs `jobs.stats`.

**Worker** (`apps/api/src/main.worker.ts` + `worker.module.ts`)

- Imports `./telemetry` first. `OTEL_SERVICE_NAME=specagentify-worker` is set in the script and in the Docker target; there's no refactor.
- Modules: Config, Logger (`buildLoggerParams`), Prisma, Observability, Idempotency, Health, Messaging, Jobs.
- Listens on `WORKER_PORT`, serving only `/api/health/live` and `/api/health/ready`. Readiness covers the DB plus a `broker` check registered through `HealthService.register`.
- On consumer-cancel from the broker (queue deleted): re-assert topology and re-consume.
- **Shutdown**, an explicit drain in `main.worker.ts` before `app.close()` (which disconnects Prisma):
  1. Stop the scheduler.
  2. Cancel the consumers.
  3. Await in-flight work, max 8 s.
  4. Stop the relay.
  5. Close the connection.

  Compose and Docker get `stop_grace_period: 15s`.

**Build and dev**

- `nest-cli.json` has `deleteOutDir`. The worker dev script compiles to its own outDir, so the two watchers don't delete each other's `dist`.
- Turbo `dev` runs `dev:api` and `dev:worker`.
- Dockerfile: `FROM runner AS worker` with a worker CMD and its own `HEALTHCHECK` on `WORKER_PORT`. `api` stays the default target.

**Operations API** (`apps/api/src/jobs/operations/`)

- `Operation` is added to `TENANT_MODELS`.
- Built from the existing pieces: `keysetArgs`/`toPage`, `ZodValidationPipe`, `AppException` and `AuditService.record`. Audit records `operation.retried`, `operation.cancelled` and `operation.requeued`.

| Route                                                                   | Permission                                 | Rule                                                 |
| ----------------------------------------------------------------------- | ------------------------------------------ | ---------------------------------------------------- |
| `GET /api/operations?projectSlug&type&status&deadLettered&cursor&limit` | `workspace:read`                           |                                                      |
| `GET /api/operations/:id`                                               | `workspace:read`                           | Includes children (by `parentId`)                    |
| `POST /api/operations/:id/retry`                                        | `import:run`                               | `WHERE status='FAILED' AND "deadLetteredAt" IS NULL` |
| `POST /api/operations/:id/requeue`                                      | **`operations:manage`** (new, Owner/Admin) | Dead-lettered ops only                               |
| `POST /api/operations/:id/cancel`                                       | `import:run`                               | See below                                            |

- **Retry and requeue** share one service method:
  - `attempt+1`, back to `QUEUED`;
  - clears `cancelRequested`, `deadLetteredAt` and the error fields;
  - enqueues in the same transaction;
  - responds 409 `OPERATION_NOT_RETRYABLE` otherwise.
- **Cancel:**
  - `QUEUED` → `CANCELLED`;
  - fresh `RUNNING` → set `cancelRequested`;
  - stale `RUNNING` → `CANCELLED`;
  - terminal → 409 `OPERATION_NOT_CANCELLABLE`.

  This replaces the story's separate `/dead-letters` routes with a `deadLettered` filter plus `/:id/requeue`, giving fewer routes with the same capability.

- **Shared:**
  - `packages/shared/src/operations/operation.schema.ts`;
  - error codes in `api-error.ts`;
  - audit actions;
  - `operations:manage` in `permissions.ts` (the array, the admin list and `permissionActions`) and in the `permissions.test.ts` matrix;
  - explicit exports in `index.ts`.

**Tests**

- **Unit:**
  - outbox: tx-only, 16 KB cap;
  - relay: claim, mandatory return, backoff;
  - runner: every transition, plus stale attempt, duplicate, missing op, max attempts, cancel;
  - retry policy;
  - reaper;
  - retention;
  - cancel and retry races;
  - controller.
- **Integration:**
  - routes in `route-inventory.int-spec.ts`;
  - `isolationCases` + an `operationId` fixture in `tenant-isolation/registry.ts`;
  - a new `jobs.int-spec.ts` against real RabbitMQ, using a `sa-test` topology purged in setup and a test-only handler. It covers every story scenario:
    - a rolled-back transaction publishes nothing;
    - committed → processed exactly once;
    - crash before ack → redelivery skipped, reaper recovers, effect happens once;
    - retryable → retried → succeeded;
    - non-retryable → `FAILED`;
    - exhausted → `FAILED` + `sa.dead`;
    - broker unreachable → rows stay unsent → drain after the URL is fixed;
    - deleted queue → publish returned → topology re-asserted → delivered.

## Phase C: web Operations page → checkpoint 2

- Replace the `ComingSoonPage` at `operations` in `apps/web/src/app.tsx`. The nav item already exists.
- `apps/web/src/features/operations/`:
  - `api.ts`:
    - `['ws', id, 'operations', …]` keys;
    - `useInfiniteQuery` + `pageSchema(operationSchema)`;
    - `refetchInterval` only while an item is `QUEUED` or `RUNNING`;
    - mutations invalidate.
  - `operations-page.tsx`:
    - `PageHeader` + `DataTable`;
    - type and status filters;
    - an "All / Dead-lettered" toggle (buttons with `aria-pressed`, inside `<Can permission="operations:manage">`);
    - status badges (adds `success`/`warning` variants to `badge.tsx`);
    - a `role="progressbar"` div;
    - skeleton, empty (first-run and filtered) and `ErrorState`.
  - `operation-detail-dialog.tsx` on the existing `dialog.tsx`:
    - queued / started / finished, the attempt count, and the last error with its hint (`describeError`);
    - children;
    - Retry, Cancel (via `ConfirmDialog`) and Requeue, each inside `<Can>`.
- No new dependencies.
- `operations.test.tsx` (`renderWithProviders` + `mockApi`) covers empty, list, polling start and stop, Viewer-disabled controls, retry, cancel, the dead-lettered toggle and axe.

## Phase D: CI, docs, gate

- **CI integration job:** a `rabbitmq` service pinned by digest. `INTEGRATION_RABBITMQ_URL` goes in `turbo.json` `passThroughEnv` and in `setup-env.ts`.
- **Docs:**
  - `.agents/repos/api/SETUP.md`: env refusal, primitives (`OutboxService`, `@JobHandler`), an "Adding a job" checklist, the worker container, and the queue-type change caveat (`PRECONDITION_FAILED`: delete the queues).
  - The `consumer_timeout` note: jobs must finish in under 30 min or chunk.
  - `.agents/STRUCTURE.md`.
  - `docs/security/threat-model.md`: entry points (worker health, consumers), new routes, TM rows for poisoned/cross-tenant messages and raw-SQL maintenance.
  - `security-checklist.md` SEC rows, `secrets.md` and `docs/dependencies.md`.
  - Tick the story boxes; S04 status in `.claude/plans/README.md`.
- Then `verification-before-completion` → `agent-quality-gate` (includes `security-gate`), checking each acceptance criterion explicitly. Hand back for your commit and PR.

## Verification

```bash
pnpm db:up
pnpm --filter @specagentify/database db:generate
pnpm turbo run typecheck lint test build
pnpm --filter @specagentify/api test:integration
pnpm format:check
```

Then a manual run with `pnpm dev` (API + worker):

- Seed an operation through the test handler, then check the RabbitMQ management UI (`:15672`) and `/operations` in the browser preview.
- Kill the worker mid-job: the operation is recovered once, with no duplicate effect.
- Confirm `GET :3002/api/health/ready` shows `broker: up`.
