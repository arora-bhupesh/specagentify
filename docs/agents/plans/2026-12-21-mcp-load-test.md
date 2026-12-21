# Plan: MCP load test (follow-up to the scalability assessment)

**Goal:** measure what one and two API replicas actually sustain on the MCP
hot path, and prove or disprove the assessment's claim that per-instance rate
limits multiply with replicas. No application code changes.

**Deliverables** (`infra/loadtest/`, plain Node 22 scripts, no new dependencies):

1. `upstream.mjs`: stub upstream API (`GET /books/:id`) with configurable latency,
   so tool calls don't loop back into the API under test.
2. `seed.mjs`: with an API in `DISABLE_AUTH` mode, creates a project whose
   environment points at the stub, one manual tool and N API keys; prints JSON.
3. `load.mjs`: open-model (constant arrival rate) load generator over one or
   more API base URLs, staged rates, `tools/call` or `tools/list`, outcome
   classification (ok / HTTP status / JSON-RPC error / tool error code),
   latency percentiles, optional Postgres sampling via `docker exec`.
4. `README.md`: how to run, the scenarios, and the measured results.
5. Results summarised in `docs/architecture/scalability-assessment.md`.

**Isolation:** separate database `specagentify_load` in the local Postgres
container; test API replicas on ports 3100/3101; the developer's own dev
servers and dev database are untouched.

**Scenarios**

- Capacity: 1 then 2 replicas, rate limits raised by env, rising stages
  (50 → 100 → 200 → 400 → 800 req/s), 20 ms upstream latency.
- Limits: 2 replicas, default limits, one key, 30 req/s for 60 s of
  `tools/list` (per-key 600/min) and of `tools/call` (per-tool 120/min).
  Shared limits would allow ~600 / ~120; per-instance ones ~1,200 / ~240.

**Gate:** format:check, lint/typecheck unaffected (scripts are outside
workspace packages), assessment doc updated with numbers, PR + CI.
