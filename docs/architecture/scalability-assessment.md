# Scalability assessment: can SpecAgentify take 1M requests/hour?

## Context

The question: if 10,000 users drive ~1M requests per **hour** at a deployed
SpecAgentify (web, API, worker deployed separately), does the code hold up? How
are caching, logging, queues and the database used under that load?

Target: **1M/hour ≈ 280 req/s average, ~1,000 req/s at peak**, several API
replicas. Assessed on 2026-12-21 against `main` at `ae34d06`: first by reading
the code, then measured with the load test in [`infra/loadtest/`](../../infra/loadtest/README.md)
(see [Measured results](#measured-results)). Fixes are listed at the end as
future stories.

## Short answer

The **code is well built for correctness** (outbox + RabbitMQ for background
work, SKIP LOCKED claims, advisory-locked scheduler, keyset pagination, batched
retention, versioned tool cache, JSON logs with redaction, stateless MCP). It
is **not yet built for 1M/hour**. Five things break first, in this order:

1. Per-instance in-memory rate limits and breakers (wrong as soon as there are 2+ API replicas).
2. ~10 database round trips per MCP tool call, with no pooler in front of Postgres.
3. One `ToolInvocation` row per call → ~24M rows/day, ~2B rows at 90-day retention, deleted row by row.
4. Dashboard/activity stats computed live over raw invocation rows (`percentile_cont` over 30 days).
5. 100% trace sampling with ~10 Prisma spans per call.

The web app is a static SPA behind nginx with immutable asset caching — it
scales trivially (put a CDN in front). RabbitMQ is **not** on the request hot
path, and it should not be: an MCP tool call is synchronous (the agent waits
for the upstream answer), so queueing it adds latency without adding capacity.

## Where the load lands

Nearly all of the 1M/hour is agents calling `POST /mcp/:projectSlug`
(`tools/list`, `tools/call`). Path per call:

`Caddy → ThrottlerGuard → McpGuard → McpService → ExecutionService → upstream API → InvocationRecorder`

DB work per `tools/call` (from the code):

| Step                                                   | Query                          | File                                                     |
| ------------------------------------------------------ | ------------------------------ | -------------------------------------------------------- |
| API key lookup (+ projects, toolsets, workspace joins) | `apiKey.findUnique`            | `apps/api/src/api-keys/api-key-auth.service.ts`          |
| Key creator still a member                             | `workspaceMember.findUnique`   | same                                                     |
| Last-used write (≤1/min/key)                           | `apiKey.updateMany`            | same                                                     |
| Project by slug                                        | `project.findFirst`            | `apps/api/src/mcp/mcp.guard.ts`                          |
| Toolset (toolset endpoints)                            | `toolset.findFirst`            | same                                                     |
| Project again                                          | `project.findFirst`            | `apps/api/src/execution/execution.service.ts:157`        |
| Tool again (registry already has it)                   | `tool.findFirst`               | `execution.service.ts:169`                               |
| Policies                                               | `policy.findMany`              | `execution.service.ts:325`                               |
| Pre-hooks                                              | `loadHooks`                    | `execution.service.ts:435`                               |
| Upstream credentials                                   | `upstreamAuthProfile.findMany` | `apps/api/src/upstream-auth/auth-resolver.service.ts:91` |
| Activity row                                           | `toolInvocation.create`        | `apps/api/src/execution/invocation-recorder.service.ts`  |

Measured: **~14.8 Postgres transactions per call** (each Prisma query is its
own transaction). At 1M/hour that is **~4,000 tx/s average, ~15,000 tx/s at
peak**. Postgres can do that, but only with pooling and short queries; today
each API replica opens Prisma's default pool (CPU×2+1, ~24 connections
measured) straight to Postgres.

## Findings by area

### 1. Horizontal scaling and in-memory state — HIGH

| State                                                                                             | Where                                                                             | Effect with N replicas                                                                                             |
| ------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| Nest `ThrottlerModule` (per-IP 120/min, per-key `MCP_RATE_LIMIT_PER_MINUTE`, `/mcp` IP 6,000/min) | `apps/api/src/app.module.ts`, `mcp/mcp-throttle.ts` — default in-memory storage   | Limits become N× the configured value; a client hitting different replicas bypasses them                           |
| Per-tool limit (`MCP_TOOL_RATE_LIMIT_PER_MINUTE`)                                                 | `FixedWindowLimiter` in `mcp/mcp.service.ts:80`                                   | Same N× drift                                                                                                      |
| Policy rate limits                                                                                | `FixedWindowLimiter` in `execution.service.ts:143`                                | Customer-configured limits are not enforced as written                                                             |
| Circuit breaker per (project, upstream)                                                           | `CircuitBreaker` in `execution/resilience.ts`                                     | Each replica must see 5 failures before opening; upstream gets hammered N× longer                                  |
| Per-project concurrency (`maxConcurrentCalls`, default 10, max 100) and per-key concurrency       | `Bulkhead` in `execution/resilience.ts`, used by `execution.service.ts` `acquire` | Cap is N× per project; and one replica's queueing turns into instant `RATE_LIMITED` failures under load (measured) |
| Tool registry cache                                                                               | `mcp/tool-registry.cache.ts`                                                      | Fine per replica (versioned, safe); but LRU of **100 projects** will thrash with thousands of active projects      |

The code comments acknowledge these are per-instance. That is acceptable for
one replica; at 1M/hour it is a correctness problem (customer-facing limits)
not just a performance one.

**Recommend:** Redis (or Valkey) as shared store for throttler
(`@nest-lab/throttler-storage-redis`), tool/policy limiters and breaker state;
raise registry LRU size (memory-bounded, e.g. 2–5k projects).

### 2. Deployment topology — HIGH

- `docker-compose.prod.yml` runs **one** `api`, one `worker`, on one host.
  Node is single-threaded; one API process realistically serves a few hundred
  simple req/s, less with ~10 queries + an upstream call each.
- Caddy proxies to `api:3000` as a single upstream; `docker compose --scale api=N`
  would rely on DNS round-robin, which Caddy does not balance reliably.
- **Recommend:** run API replicas behind a real load balancer (ECS/Kubernetes/
  Fly etc., or Caddy `dynamic a` upstreams with health checks); autoscale on
  CPU and p95 latency; keep the worker as its own scalable service.
- The web container: serve `dist/` from a CDN/object storage; nginx config is
  already correct (`/assets/` immutable 1y, `index.html` no-cache).

### 3. Database connections and query count — HIGH

- No pooler. **Recommend:** PgBouncer (transaction mode) or the managed
  provider's pooler; set `connection_limit` per replica deliberately
  (`?connection_limit=…&pgbouncer=true`); `infra/deploy/env.example` already
  hints at a pooled URL but nothing enforces it.
- Remove redundant reads: execution re-reads the project and tool the guard and
  registry already hold; policies, pre-hooks and auth profiles can live in the
  versioned registry (they already bump `policyVersion` / hook versions).
  Target: **3–4 queries per call** (key, member, upstream auth if dynamic, insert).
- API key auth is deliberately uncached ("revocation is immediate"). Option: a
  5–10 s cache keyed by key hash, invalidated by a pub/sub message on revoke —
  a product decision, not a code bug.

### 4. Activity log (`ToolInvocation`) — HIGH at this volume

- 1M/hour → ~24M rows/day; with 90-day retention ~2B rows, each with up to 4
  index entries and optional JSON payloads (capped by `payloadCapKb`).
- Retention (`jobs/retention.service.ts`) deletes in 5k-row batches daily —
  24M deletes/day means heavy WAL, vacuum pressure and index bloat.
- **Recommend:** range-partition `ToolInvocation` by `createdAt` (daily or
  weekly), make retention `DROP PARTITION`; consider writing invocation rows
  asynchronously in batches (buffer → multi-row insert, or via the outbox/queue)
  so the insert is off the request's critical path; store large payloads in S3
  rather than JSONB if payload logging is common.

### 5. Analytics queries — MEDIUM

- `activity.service.ts:162–182` runs three scans per stats request: count,
  `percentile_cont` p50/p95, per-day group-by, top tools, over up to 30 days of
  raw rows (tens of millions for a busy workspace).
- `dashboard.service.ts` onboarding check does `toolInvocation.findFirst
where ok/caller` — cheap normally, but un-indexed filters on a huge table.
- Error-spike scan (`notification-scan.service.ts:103`) every 15 min over the
  last 15 min via the `createdAt` index — fine.
- **Recommend:** hourly rollup table (calls, errors, latency histogram per
  project/tool/hour) maintained by the worker; stats read rollups. Percentiles
  from histogram buckets.

### 6. Logging — MEDIUM (cost) / good design

- Good: pino JSON to stdout, redaction paths, request IDs, trace IDs, health
  probes excluded, query strings stripped.
- At 1M/hour: ~1M request log lines/hour plus warn lines (e.g. every refused
  key logs a warn — an attacker can amplify logs). Pino writes synchronously to
  stdout by default.
- **Recommend:** ship stdout to a log pipeline (Loki/CloudWatch/Datadog) with
  retention set; consider `LOG_LEVEL=warn` for MCP success lines or sampling
  success logs; rate-limit repeated warn lines; use pino async destination.
- The **activity log is the product's audit of calls**; app logs need not
  duplicate it.

### 7. Tracing — MEDIUM

- `telemetry.ts` uses default sampling (100%) with HTTP, Express, Nest and
  **Prisma** instrumentation → ~15–20 spans per call, ~5M spans/hour.
- **Recommend:** set `OTEL_TRACES_SAMPLER=parentbased_traceidratio`,
  `OTEL_TRACES_SAMPLER_ARG=0.01–0.05` (NodeSDK reads these env vars; no code
  change) and keep errors via tail sampling in the collector. Add metrics
  (RED per route, DB pool, event-loop lag) — only traces exist today.

### 8. Upstream calls — MEDIUM

- `SafeHttpClient` uses one undici `Agent` with `connections: 64` per origin per
  replica. A slow upstream (2 s) caps one origin at ~32 req/s per replica;
  further calls queue inside Node.
- Retries (2, with backoff) multiply load on struggling upstreams; the
  per-instance breaker (above) makes this worse across replicas.
- **Recommend:** make the per-origin connection cap configurable, expose queue
  depth as a metric, and share breaker state.

### 9. Queues / RabbitMQ — OK

- Correct use: imports, enrichment, evals, emails, notifications via a
  transactional outbox (`jobs/outbox-relay.service.ts`, `FOR UPDATE SKIP
LOCKED`), quorum queues in prod, prefetch 2–5, dead-lettering, 8 s drain.
- Scheduler runs on every worker with a transaction-scoped advisory lock —
  safe to run several workers.
- Only scale note: outbox relay polls Postgres; fine at these job volumes.
  Not needed on the MCP hot path.

### 10. Other things already in good shape

- Stateless MCP transport (no sessions) → any replica can serve any request.
- Tool registry cache keyed by versions, with single-flight builds.
- Keyset pagination for activity; capped exports.
- Last-used key writes throttled to 1/min/key.
- Idempotency records keyed per principal with expiry index.
- Body limit 1 MB, helmet, per-IP and per-key limits (once shared).

## Suggested order of work (future stories)

1. Shared Redis for throttling, tool/policy limits, breaker; registry LRU size.
2. API replicas behind a load balancer + PgBouncer + explicit pool sizes.
3. Trim per-call queries (move policies/hooks/auth profiles into the cache).
4. Partition `ToolInvocation`, drop-partition retention, batched async insert.
5. Hourly rollups for activity stats and dashboard.
6. Trace sampling + metrics; log volume controls.
7. Rerun [`infra/loadtest/`](../../infra/loadtest/README.md) on separate
   machines (replicas, Postgres, generator) before and after each fix.

## Measured results

Full tables and method: [`infra/loadtest/README.md`](../../infra/loadtest/README.md).
Everything ran on one 11-core laptop (API, Prisma, Postgres in Docker, stub
upstream with 20 ms latency, load generator), so the numbers are indicative.

- **One API replica sustains ~400 tool calls/s** (p95 158 ms) and collapses
  before 600/s (p50 2 s, most calls refused by the project concurrency cap).
  At 1M/hour (~1,000/s peak) that means **at least 3 replicas, better 4–5**,
  each with ~3 CPU cores.
- **Prisma's query engine uses most of the CPU**: at 400 calls/s the Node main
  thread ran at ~75% and about ten engine threads at ~20% each. Postgres
  sessions were mostly idle, waiting on the client. Fewer queries per call
  (finding 3) is the biggest per-replica win.
- **~14.8 Postgres transactions per call**, ~24 pooled connections per replica.
- **Two replicas on the same laptop gave no gain**: the machine ran out of
  CPU (5.5% idle). Horizontal scaling still needs a run on separate machines.
- **Rate limits multiply with replicas (confirmed)**: one key at 30 req/s for
  55 s got 599 `tools/list` through a 600/min limit on one replica, and
  **1,199** on two; 120 vs **240** `tools/call` through the 120/min per-tool
  limit.
- **New finding**: the per-project concurrency cap (`maxConcurrentCalls`,
  default 10) is also per instance, and turns overload into immediate
  `RATE_LIMITED` results rather than queueing. Added to finding 1.

## Still to confirm

- Horizontal scaling: rerun the load test with replicas, Postgres and the
  generator on separate machines.
- Behaviour with a slow upstream (e.g. 2 s) and with payload logging on.
- Partitioning and rollups (findings 4 and 5) need data volume, not request
  rate: test with ~100M `ToolInvocation` rows.
