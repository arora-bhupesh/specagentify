# MCP load test

Measures what the API sustains on its hot path, `POST /mcp/:projectSlug`
(`tools/call` and `tools/list`), and whether rate limits hold across replicas.
Background and findings: [scalability assessment](../../docs/architecture/scalability-assessment.md).

Plain Node 22 scripts, no dependencies:

| File           | What it does                                                                                                                                                                                                                            |
| -------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `upstream.mjs` | Stub upstream API: `GET /books/:id` after a fixed delay. Tool calls take the real outbound path without looping back into the API under test.                                                                                           |
| `seed.mjs`     | Through the API's own endpoints: a project whose environment points at the stub, one read-only manual tool and N API keys. Prints `{ slug, tool, keys }`.                                                                               |
| `load.mjs`     | Open-model load: requests start at a fixed rate whether or not earlier ones finished. Round-robins over API base URLs (a stand-in for a load balancer) and keys. Reports outcomes, latency percentiles and, optionally, Postgres stats. |

## Run it locally

Never point this at production: seeding needs `DISABLE_AUTH=true`, which the
API refuses when `NODE_ENV=production`.

```bash
# 1. A separate database, so the dev database stays clean.
docker exec specagentify-postgres-1 createdb -U specagentify specagentify_load
export LOAD_DB='postgresql://specagentify:specagentify@localhost:55432/specagentify_load?schema=public'
(cd packages/database && DATABASE_URL=$LOAD_DB DIRECT_URL=$LOAD_DB pnpm exec prisma migrate deploy)

# 2. Build the API, start the stub upstream and one or more API replicas.
pnpm turbo run build --filter=@specagentify/api
node infra/loadtest/upstream.mjs --port 4100 --latency-ms 20 &
(cd apps/api && NODE_ENV=test PORT=3100 DATABASE_URL=$LOAD_DB DIRECT_URL=$LOAD_DB \
  DISABLE_AUTH=true OUTBOUND_ALLOW_PRIVATE=true TRUST_PROXY=1 \
  MCP_RATE_LIMIT_PER_MINUTE=10000000 MCP_TOOL_RATE_LIMIT_PER_MINUTE=10000000 \
  node dist/main.js > /tmp/api-3100.log &)

# 3. Seed, then load.
node infra/loadtest/seed.mjs --api http://127.0.0.1:3100 --keys 20 --max-concurrent 100 > /tmp/seed.json
node infra/loadtest/load.mjs --seed /tmp/seed.json --targets http://127.0.0.1:3100 \
  --stages 50:20,100:20,200:20,400:20 --mode call --ips 1000 \
  --pg-container specagentify-postgres-1 --out /tmp/capacity.json
```

Things the scenario has to account for:

- **Per-IP limit on `/mcp`** (6,000/min, not configurable): `--ips N` sends
  `X-Forwarded-For` from N addresses, which the API trusts with `TRUST_PROXY=1`.
- **Per-key and per-tool limits**: raised by env for capacity runs, left at
  their defaults for limit runs.
- **Per-project concurrency** (`maxConcurrentCalls`, default 10, max 100):
  calls beyond it fail fast with `RATE_LIMITED`. `--max-concurrent 100` on seed.
- Use a **fresh key** (seed again) for each limit run: windows are fixed and
  start at a key's first request.

Outcomes: `ok`, `http_<status>` (429 = throttler), `rpc_<code>`,
`tool_<CODE>` (e.g. `tool_RATE_LIMITED`), `timeout`, `net_error`,
`client_dropped` (generator's own in-flight cap reached).

## Results (2026-12-21, `main` at `ae34d06`)

One MacBook (11 cores) runs everything: API replicas, Prisma engines,
Postgres 16 in Docker Desktop, the stub upstream (20 ms) and the generator.
Treat the numbers as **relative and indicative**, not as production capacity.

### Capacity: one replica, `tools/call`

| Offered req/s | OK req/s | p50 ms | p95 ms | p99 ms | Postgres tx/s | Other outcomes                     |
| ------------: | -------: | -----: | -----: | -----: | ------------: | ---------------------------------- |
|            50 |       50 |     35 |     49 |     58 |           739 |                                    |
|           100 |      100 |     30 |     55 |     97 |         1,442 |                                    |
|           200 |      200 |     30 |     65 |    164 |         3,016 |                                    |
|           300 |      300 |     33 |     78 |    101 |         4,425 |                                    |
|           400 |      400 |     47 |    158 |    219 |         5,915 |                                    |
|           600 |      146 |  2,173 |  3,995 |  5,952 |         7,029 | 8,973 `RATE_LIMITED`, 110 net errs |

- **One replica sustains ~400 calls/s** and collapses before 600: queued work
  fills the project's 100 concurrency slots, and calls fail fast.
- **~14.8 Postgres transactions per tool call** (5,915 / 400). Each Prisma
  query is its own transaction; this matches the ~10–11 queries counted in the
  code plus the activity insert and the key's last-used update.
- Prisma's default pool held **~24 connections** per replica.
- At 400 calls/s the Node main thread ran at ~75% CPU and about ten Prisma
  query-engine threads at ~20% each: **~3 cores per replica, mostly Prisma**.
  Postgres sessions were mostly idle, waiting for the client: the database
  was not the limit.

### Capacity: two replicas

| Offered req/s | OK req/s | p50 ms | p95 ms | p99 ms | Postgres tx/s |
| ------------: | -------: | -----: | -----: | -----: | ------------: |
|           200 |      200 |     32 |     88 |    217 |         2,853 |
|           400 |      400 |     60 |    623 |    707 |         5,989 |
|           600 |      239 |  2,537 |  4,525 |  5,875 |         7,567 |

No gain: the laptop itself ran out of CPU (5.5% idle at 450 req/s). This setup
cannot show horizontal scaling; repeat with replicas, Postgres and the
generator on separate machines.

### Rate limits across replicas (default limits, one key, 30 req/s for 55 s)

| Limit                           | Configured | 1 replica allowed | 2 replicas allowed |
| ------------------------------- | ---------: | ----------------: | -----------------: |
| Per key (`tools/list`)          |    600/min |               599 |          **1,199** |
| Per key per tool (`tools/call`) |    120/min |               120 |            **240** |

Confirmed: in-memory limits multiply with the number of replicas.
