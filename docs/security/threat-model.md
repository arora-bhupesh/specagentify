# Threat model

What specagentify defends against, where the trust boundaries are, and every
way in. Controls (`SEC-*`) are defined in
[security-checklist.md](./security-checklist.md); secrets in
[secrets.md](./secrets.md).

**Update when** a route, entry point, component, external integration or trust
boundary is added or changed. The
[`security-gate`](../../.agents/skills/security-gate/SKILL.md) blocks a story
that changes these without updating this file.

## System and trust boundaries

Solid lines exist today; dashed lines are planned.

```mermaid
flowchart LR
  subgraph Internet["Internet (untrusted)"]
    Browser["Browser SPA<br/>apps/web"]
    Agent["MCP client / LLM agent"]
  end

  subgraph Platform["Our platform (trusted)"]
    Web["nginx static web<br/>CSP + headers"]
    API["NestJS API /api/*<br/>authn → authz → Zod"]
    Worker["Worker: relay, consumers, scheduler<br/>health only over HTTP"]
  end

  subgraph Data["Data stores"]
    PG[("Postgres<br/>Prisma + tenant guard")]
    S3[("S3 bucket<br/>presigned uploads")]
    MQ[("RabbitMQ<br/>job refs only")]
  end

  subgraph ThirdParty["Third parties"]
    Supa["Supabase Auth + JWKS"]
    Upstream["Tenant upstream APIs"]
    Obs["OTel collector"]
  end

  Browser --> Web
  Browser -->|"Bearer JWT"| API
  Browser -->|"sign-in"| Supa
  Browser -->|"presigned PUT"| S3
  API -->|"JWKS"| Supa
  API --> PG
  API -->|"presign"| S3
  API -->|"SafeHttpClient + egress allowlist"| Upstream
  API -->|"scrubbed"| Obs
  API -->|"outbox rows, same tx"| PG
  Agent -.->|"/mcp API key or OAuth"| API
  Worker --> PG
  Worker -->|"amqps"| MQ
  Worker -->|"scrubbed"| Obs
  Worker -.->|"SafeHttpClient"| Upstream
```

Boundaries that matter most:

1. **Internet → API.** Every request is untrusted until authn (SEC-AUTHN-04),
   authz (SEC-AUTHZ-01) and validation (SEC-INPUT-01) pass.
2. **Tenant → tenant.** Workspaces share one database; isolation is enforced in
   the guard, the data layer and tests (SEC-AUTHZ-04 to SEC-AUTHZ-06).
3. **API → tenant upstreams.** Tenants choose the URLs we call: SSRF territory
   (SEC-NET-01, SEC-NET-03).
4. **Our tool catalog → client LLMs** (planned). Text from imported specs is
   read by someone else's LLM: tool poisoning (SEC-MCP-01).
5. **Imported spec → tool engine.** `packages/tool-engine` (S03) parses
   already-dereferenced, attacker-controlled OpenAPI data and later builds the
   upstream HTTP request from LLM-supplied arguments (SEC-MCP-09, SEC-MCP-10).
   It performs no I/O and exposes no entry point of its own.
6. **Broker → worker** (S04). Messages are untrusted input: the envelope is
   Zod-validated, carries references only, and the worker re-reads the
   `Operation` scoped by workspace and attempt before acting (SEC-INPUT-09,
   SEC-AUTHZ-08). The API never connects to the broker; it writes outbox rows
   in its own transaction (SEC-DATA-11).

## Entry points

All API routes are under `/api`. "Permission" routes resolve the active
workspace from the `x-workspace-id` header (or the `:id` param where noted) and
check membership + role.

| Entry point                                              | Access                                                          | Input (shared Zod schema)                                  |
| -------------------------------------------------------- | --------------------------------------------------------------- | ---------------------------------------------------------- |
| `GET /api/health/live`                                   | public (not rate limited)                                       | —                                                          |
| `GET /api/health/ready`                                  | public (not rate limited)                                       | —                                                          |
| `GET /api/auth/me`                                       | authenticated                                                   | —                                                          |
| `GET /api/workspaces`                                    | authenticated (own memberships)                                 | —                                                          |
| `PATCH /api/workspaces/:id`                              | `workspace:manage` (workspace from `:id`)                       | `updateWorkspaceSchema`                                    |
| `POST /api/workspaces/:id/activate`                      | `workspace:read` (workspace from `:id`)                         | —                                                          |
| `GET /api/projects`                                      | `workspace:read`                                                | `projectListQuerySchema`                                   |
| `GET /api/projects/trash`                                | `workspace:read`                                                | —                                                          |
| `POST /api/projects`                                     | `projects:write`                                                | `createProjectSchema`                                      |
| `GET /api/projects/:slug`                                | `workspace:read`                                                | —                                                          |
| `PATCH /api/projects/:slug`                              | `projects:write`                                                | `updateProjectSchema`                                      |
| `DELETE /api/projects/:slug`                             | `projects:write`                                                | —                                                          |
| `POST /api/projects/:slug/restore`                       | `projects:write`                                                | —                                                          |
| `POST /api/projects/:slug/change-slug`                   | `projects:write`                                                | `changeProjectSlugSchema`                                  |
| `GET /api/projects/:slug/environments`                   | `workspace:read`                                                | —                                                          |
| `POST /api/projects/:slug/environments`                  | `projects:write`                                                | `createEnvironmentSchema`                                  |
| `PATCH /api/projects/:slug/environments/:environmentId`  | `projects:write`                                                | `updateEnvironmentSchema`                                  |
| `DELETE /api/projects/:slug/environments/:environmentId` | `projects:write`                                                | —                                                          |
| `POST /api/storage/presign-upload`                       | `import:run`                                                    | `presignUploadRequestSchema`                               |
| `GET /api/projects/:slug/imports`                        | `workspace:read`                                                | —                                                          |
| `POST /api/projects/:slug/imports/preview`               | `import:run`                                                    | `previewImportSchema`                                      |
| `POST /api/projects/:slug/imports/:previewId/commit`     | `import:run` (+ `Idempotency-Key`)                              | `commitImportSchema`                                       |
| `GET /api/projects/:slug/tools`                          | `workspace:read`                                                | `toolListQuerySchema`                                      |
| `GET /api/projects/:slug/tools/:toolId`                  | `workspace:read`                                                | — (id must be a UUID in the project)                       |
| `PATCH /api/projects/:slug/tools/:toolId`                | `tools:write`                                                   | `updateToolSchema` (merge-patch overrides)                 |
| `POST /api/projects/:slug/tools/bulk`                    | `tools:write`                                                   | `bulkToolActionSchema`                                     |
| `POST /api/projects/:slug/tools/manual`                  | `tools:write`                                                   | `manualToolDefinitionSchema`                               |
| `PUT /api/projects/:slug/tools/:toolId/manual`           | `tools:write`                                                   | `updateManualToolSchema`                                   |
| `DELETE /api/projects/:slug/tools/:toolId`               | `tools:write`                                                   | —                                                          |
| `POST /api/projects/:slug/tools/:toolId/execute`         | `tools:write`; calls go upstream with the project's credentials | `executeToolRequestSchema` (+ the tool's `mcpInputSchema`) |
| `GET /api/projects/:slug/auth-profiles`                  | `workspace:read` (no secrets returned)                          | —                                                          |
| `POST /api/projects/:slug/auth-profiles`                 | `credentials:write`                                             | `createAuthProfileSchema`                                  |
| `PATCH /api/projects/:slug/auth-profiles/:profileId`     | `credentials:write`                                             | `updateAuthProfileSchema` (+ per-type config)              |
| `DELETE /api/projects/:slug/auth-profiles/:profileId`    | `credentials:write`                                             | —                                                          |
| `GET /api/operations`                                    | `workspace:read`                                                | `operationListQuerySchema`                                 |
| `GET /api/operations/:id`                                | `workspace:read`                                                | — (id must be a UUID)                                      |
| `POST /api/operations/:id/retry`                         | `import:run`                                                    | —                                                          |
| `POST /api/operations/:id/cancel`                        | `import:run`                                                    | —                                                          |
| `POST /api/operations/:id/requeue`                       | `operations:manage`                                             | —                                                          |
| `GET /api/api-keys`                                      | `apikeys:manage:own` (own keys; all with `apikeys:manage`)      | —                                                          |
| `POST /api/api-keys`                                     | `apikeys:manage:own`; full key once, `no-store`, not idempotent | `createApiKeySchema`                                       |
| `PATCH /api/api-keys/:id`                                | `apikeys:manage:own` (own keys unless `apikeys:manage`)         | `updateApiKeySchema`                                       |
| `POST /api/api-keys/:id/rotate`                          | `apikeys:manage:own`; successor key once, `no-store`            | —                                                          |
| `POST /api/api-keys/:id/revoke`                          | `apikeys:manage:own`                                            | —                                                          |
| `DELETE /api/api-keys/:id`                               | `apikeys:manage:own`                                            | —                                                          |
| `GET /api/agent/whoami`                                  | agent API key (`Authorization: Bearer sa_…`)                    | —                                                          |

`packages/tool-engine` is a library with no entry points; the import routes
(S05) call it, as will execution and MCP (S09/S11). Spec URLs are fetched
through SafeHttpClient with `purpose: spec.fetch` and no project allowlist
(the spec host is not an upstream): private and metadata addresses stay
blocked (SEC-NET-01). The `import.openapi-commit.v1` worker job re-reads the
stored spec; it never fetches.

Non-HTTP and worker entry points (S04):

- **RabbitMQ consumers** (worker): only queues with a registered handler are
  consumed. Each message is checked against the job envelope schema, the
  handler map and the `Operation`'s workspace, status and attempt before any
  work (SEC-INPUT-09, SEC-AUTHZ-08).
- **Scheduler** (worker, advisory-lock leader): reaper every minute, retention
  daily. No external input.
- **Worker health** `GET /api/health/live|ready` on `WORKER_PORT` (3002):
  public, internal network only; readiness reports `db` and `broker`.

- **MCP** `POST /mcp/:projectSlug` (S11): agent API key; `Origin`
  allowlist (DNS rebinding); project must be in the key's scope (404);
  capability-filtered `tools/list`; calls go through the S09 executor.
  Per-key and per-key-tool rate limits, 10 concurrent calls per key.
  `GET`/`DELETE` → 405 (stateless, no sessions).
  Toolset endpoint `POST /mcp/:projectSlug/:toolsetSlug` (S20): same
  guards; a toolset-limited key reaches only its toolsets, and the project
  endpoint, another toolset and a missing one all give the same 404.
  `tools/list` and `tools/call` only see the toolset's members.
- **Toolsets** `/api/projects/:slug/toolsets` (S20): read `workspace:read`,
  write `tools:write`; slugs immutable; name and instructions pass the
  tool-engine text security lint (critical → 400); 50 per project, rule and
  pick caps; delete refused while unrevoked keys use the toolset.

- **Activity** `GET /api/activity`, `/activity/:id`, `/activity/export`,
  `/activity/stats` (S12): `activity:read`; payloads in the detail only with
  `activity:read:payloads`; export is metadata only, throttled and audited
  (`activity.exported`).

- **Dashboard** `GET /api/dashboard` (S16): `workspace:read`; counts only.
  Expiring-key counts follow key visibility (all keys, own keys, or none).
- **MCP self-test** `POST /api/projects/:slug/mcp/test` (S16):
  `workspace:read`, 30/min per IP. The key travels in the JSON body (never a
  URL or log) and is checked against the project before any request; the
  server then calls only its own fixed MCP URL (`PUBLIC_API_URL` + slug,
  `redirect: 'error'`, 10 s). The response never echoes the key.
- **Demo upstream** `GET /api/demo-upstream/*`, `POST /api/demo-upstream/orders`
  (S16): **public**, 300/min per IP, synthetic data only. Orders are
  unsigned ids that encode the order (decoded, validated, 24 h TTL; forging one only shows synthetic data), so there is no
  storage to fill. Calls made by agents arrive from the API's own address,
  so the limit is effectively shared by every demo user.
- **Demo project** `POST /api/onboarding/demo-project` (S16):
  `projects:write` + `import:run`, 5/min. Creates or reuses one project and
  queues the normal reviewed import; refused (`DEMO_UNAVAILABLE`) when the
  API's public URL resolves to a private address and private egress is off.

Planned: Supabase auth webhook (S18).

Source of truth is the code; the route inventory test (SEC-AUTHZ-02) lists every
route with its access. To compare:

```bash
grep -rnE "@(Controller|Get|Post|Put|Patch|Delete)\(" apps/api/src --exclude='*.spec.ts'
```

## Threats

| ID    | Threat                                                                                                                                                                                                                                   | Controls                                                       | Residual risk                                                                                                                                                                                                                                              | Story                                                                                                                                                               |
| ----- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| TM-01 | Forged or confused JWT (`none`, HS/RS confusion, wrong issuer/audience)                                                                                                                                                                  | SEC-AUTHN-01, SEC-AUTHN-02                                     | Low                                                                                                                                                                                                                                                        | S01                                                                                                                                                                 |
| TM-02 | Auth bypass flag left on in production                                                                                                                                                                                                   | SEC-AUTHN-03                                                   | Low                                                                                                                                                                                                                                                        | S01                                                                                                                                                                 |
| TM-03 | Route shipped without an access check                                                                                                                                                                                                    | SEC-AUTHN-04, SEC-AUTHZ-01, SEC-AUTHZ-02                       | Low                                                                                                                                                                                                                                                        | S02                                                                                                                                                                 |
| TM-04 | Cross-tenant read/write by guessing ids or slugs (BOLA)                                                                                                                                                                                  | SEC-AUTHZ-04, SEC-AUTHZ-05, SEC-AUTHZ-06                       | Medium until RLS (SEC-AUTHZ-07) is evaluated                                                                                                                                                                                                               | S02                                                                                                                                                                 |
| TM-05 | Privilege escalation within a workspace (BFLA)                                                                                                                                                                                           | SEC-AUTHZ-01, SEC-AUTHZ-03                                     | Low                                                                                                                                                                                                                                                        | S02                                                                                                                                                                 |
| TM-06 | SSRF via tenant-supplied base URLs or redirects                                                                                                                                                                                          | SEC-NET-01, SEC-NET-02, SEC-NET-03                             | Low; DNS rebinding between check and connect covered per hop                                                                                                                                                                                               | S01/S02                                                                                                                                                             |
| TM-07 | Secret leakage via logs, errors, telemetry or audit metadata                                                                                                                                                                             | SEC-DATA-05, SEC-DATA-06, SEC-INPUT-05, SEC-AUDIT-01           | Low                                                                                                                                                                                                                                                        | S01                                                                                                                                                                 |
| TM-08 | Stolen database dump exposes upstream credentials                                                                                                                                                                                        | SEC-DATA-01, SEC-DATA-02, SEC-DATA-03                          | Medium until rotation job exists                                                                                                                                                                                                                           | S07                                                                                                                                                                 |
| TM-09 | Upload abuse: overwriting another tenant's object, long-lived URLs                                                                                                                                                                       | SEC-DATA-07, SEC-DATA-08                                       | Low; bucket policy is infrastructure                                                                                                                                                                                                                       | S02                                                                                                                                                                 |
| TM-10 | Mass assignment / unexpected fields on writes                                                                                                                                                                                            | SEC-INPUT-01, SEC-INPUT-02                                     | Low (all write schemas strict)                                                                                                                                                                                                                             | S02                                                                                                                                                                 |
| TM-11 | Resource exhaustion: large bodies, unbounded lists, request floods                                                                                                                                                                       | SEC-INPUT-03, SEC-INPUT-04, SEC-NET-07, SEC-NET-08             | Medium until per-user/key limits                                                                                                                                                                                                                           | Low for agents: per-key HTTP limit, per-key-tool call limit, per-key and per-project concurrency, 1 MB bodies, capped results (in memory per instance)              |
| TM-12 | XSS / clickjacking in the web app                                                                                                                                                                                                        | SEC-NET-06, SEC-INPUT-08                                       | Low; `style-src 'unsafe-inline'` remains                                                                                                                                                                                                                   | S02                                                                                                                                                                 |
| TM-13 | Compromised dependency, image or CI action                                                                                                                                                                                               | SEC-SUPPLY-01 to SEC-SUPPLY-07                                 | Medium (inherent)                                                                                                                                                                                                                                          | S01                                                                                                                                                                 |
| TM-14 | Repudiation: no record of who changed what                                                                                                                                                                                               | SEC-AUDIT-01, SEC-AUDIT-02, SEC-AUDIT-03, SEC-AUDIT-04         | Medium until append-only + full event coverage                                                                                                                                                                                                             | S18                                                                                                                                                                 |
| TM-15 | Malicious OpenAPI spec (YAML bombs, external `$ref`, huge files)                                                                                                                                                                         | SEC-INPUT-07                                                   | Low; schema node budget bounds shared-ref explosions                                                                                                                                                                                                       | S05                                                                                                                                                                 |
| TM-16 | Tool poisoning: spec text with instructions aimed at client LLMs                                                                                                                                                                         | SEC-MCP-01                                                     | Planned; lint rules exist (S03), wiring is S05/S06; linting can't catch everything — reviewed import                                                                                                                                                       | S03/S05/S06                                                                                                                                                         |
| TM-17 | Rug pull: upstream spec silently changes a trusted tool                                                                                                                                                                                  | SEC-MCP-02                                                     | Low; changes need an explicit reviewed commit; scheduled checks (S21) only notify                                                                                                                                                                          | S05                                                                                                                                                                 |
| TM-18 | Confused deputy / over-broad agent access                                                                                                                                                                                                | SEC-MCP-03, SEC-AUTHN-06, SEC-AUTHN-07                         | Planned                                                                                                                                                                                                                                                    | S10/S19                                                                                                                                                             |
| TM-19 | Agent triggers destructive upstream actions                                                                                                                                                                                              | SEC-MCP-04                                                     | Planned                                                                                                                                                                                                                                                    | Partial: mutating tools need the write capability and are hidden from read-only keys; `destructiveHint` annotations. Policies S13; elicitation deferred (stateless) |
| TM-20 | Prompt injection in upstream responses relayed to agents                                                                                                                                                                                 | SEC-MCP-05                                                     | Planned; accepted residual risk, documented to users                                                                                                                                                                                                       | S09/S14                                                                                                                                                             |
| TM-21 | Agent token passed through to upstream APIs                                                                                                                                                                                              | SEC-MCP-06                                                     | Planned                                                                                                                                                                                                                                                    | S09                                                                                                                                                                 |
| TM-22 | MCP session hijack or DNS rebinding against `/mcp`                                                                                                                                                                                       | SEC-MCP-07, SEC-NET-10                                         | Planned                                                                                                                                                                                                                                                    | Low: stateless (no sessions), `Origin` allowlist, key on every request                                                                                              |
| TM-23 | Runaway LLM cost or unreviewed AI content (enrichment)                                                                                                                                                                                   | SEC-MCP-08                                                     | Planned                                                                                                                                                                                                                                                    | S15                                                                                                                                                                 |
| TM-24 | Hostile OpenAPI document abuses the tool engine (prototype pollution, cyclic or very deep schemas, huge documents)                                                                                                                       | SEC-MCP-09                                                     | Low; size cap and safe parsing remain S05 (SEC-INPUT-07)                                                                                                                                                                                                   | S03                                                                                                                                                                 |
| TM-25 | LLM-supplied arguments smuggle into the upstream request (path traversal, header/CRLF injection, host or scheme change, body prototype pollution)                                                                                        | SEC-MCP-10                                                     | Low; egress allowlist and SafeHttpClient still apply (SEC-NET-01)                                                                                                                                                                                          | S03                                                                                                                                                                 |
| TM-26 | Forged, malformed or replayed broker message makes the worker act for another tenant or re-run finished work                                                                                                                             | SEC-INPUT-09, SEC-AUTHZ-08, SEC-NET-11                         | Low; anyone with broker credentials can still enqueue refs to existing operations of any tenant, which only re-validates and skips (status/attempt checks)                                                                                                 | S04                                                                                                                                                                 |
| TM-27 | Lost or duplicated business effects (dual write, worker crash, redelivery)                                                                                                                                                               | SEC-DATA-11, SEC-AUTHZ-08                                      | Low; a run whose heartbeat stalls past the lease can overlap its restart — handlers use `ctx.once` for non-idempotent effects                                                                                                                              | S04                                                                                                                                                                 |
| TM-28 | Secrets or internals leak through job error messages shown in the Operations UI                                                                                                                                                          | SEC-INPUT-10, SEC-DATA-05                                      | Low; handler authors must not put secrets in `RetryableJobError`/`NonRetryableJobError` messages                                                                                                                                                           | S04                                                                                                                                                                 |
| TM-29 | Cross-tenant maintenance SQL (outside the tenant guard) deletes or changes the wrong rows                                                                                                                                                | SEC-AUTHZ-08                                                   | Low; limited to terminal rows by age (retention) and workspace-scoped transitions (reaper); covered by integration tests                                                                                                                                   | S04                                                                                                                                                                 |
| TM-30 | Low-privilege member requeues work an admin parked after exhausted retries                                                                                                                                                               | SEC-AUTHZ-09                                                   | Low                                                                                                                                                                                                                                                        | S04                                                                                                                                                                 |
| TM-31 | Importing another tenant's uploaded file by guessing or crafting an object key                                                                                                                                                           | SEC-DATA-12                                                    | Low; keys are random UUIDs and must match the caller's workspace prefix exactly                                                                                                                                                                            | S05                                                                                                                                                                 |
| TM-32 | A user edit or manual tool smuggles instructions to agents, loosens a tool's safety hints, or routes calls to another host                                                                                                               | SEC-MCP-01, SEC-MCP-11, SEC-INPUT-11                           | Low; edits are linted (new critical findings block), safety can only get stricter, manual paths/headers are validated                                                                                                                                      | S06                                                                                                                                                                 |
| TM-33 | Upstream credentials leak (responses, logs, audit), get silently wiped, or a call falls back to a broader credential                                                                                                                     | SEC-DATA-01, SEC-DATA-03, SEC-DATA-04, SEC-DATA-13, SEC-NET-12 | Low; deleting a tool or environment cascades its credentials without a separate audit event                                                                                                                                                                | S07                                                                                                                                                                 |
| TM-34 | Agent API key stolen from our database, logs or replay stores, guessed, or kept working after revocation, expiry or its creator losing access                                                                                            | SEC-AUTHN-06, SEC-AUDIT-01                                     | Low; a leaked key works until revoked or expired (rotate keeps the old key for 24 h); capability enforcement and per-key rate limits arrive with S11                                                                                                       | Low; a leaked key works until revoked or expired (rotate keeps the old key for 24 h); capabilities and per-key rate limits enforced (S11)                           |
| TM-35 | A tool call leaks the project's upstream credential (echoed response, redirect to another host, argument overriding the auth header/query, stored payloads, logs) or reaches a host outside the project's environments                   | SEC-MCP-06, SEC-MCP-12, SEC-NET-01, SEC-NET-03                 | Low; scrubbing replaces exact credential values only (an upstream that transforms the secret, e.g. hashes it, isn't caught); circuit breaker and concurrency limits are per API instance                                                                   | S09                                                                                                                                                                 |
| TM-36 | Activity log leaks secrets or personal data (stored payloads, exports, other roles or tenants), or keeps it forever                                                                                                                      | SEC-DATA-09, SEC-AUTHZ-03                                      | Low: payloads off by default, redacted (credential/PII keys, credential names, custom paths, echoes) and capped before storage, optionally encrypted per row; Viewers get metadata only; exports are metadata only and audited; per-project retention      | S12                                                                                                                                                                 |
| TM-37 | Onboarding helpers misused: the MCP self-test as an SSRF or key-guessing oracle, or the public demo upstream as a storage or traffic sink                                                                                                | SEC-NET-13, SEC-AUTHN-06                                       | Low: self-test targets only our own MCP URL, is throttled and needs a workspace member; demo data is synthetic and stateless                                                                                                                               | S16                                                                                                                                                                 |
| TM-38 | Toolsets widen access or poison agents: a limited key reaching the whole project after its toolset rows vanish, a name glob causing catastrophic backtracking, or toolset instructions injecting prompts into the agent's system context | SEC-AUTHZ-10, SEC-MCP-03                                       | Low: scope fails closed (`toolsetScoped` flag, empty set → nothing), keys can only name toolsets of the same project (composite FKs), globs use a linear matcher capped at 100 chars, instructions are linted and shown only to the toolset's own endpoint | S20                                                                                                                                                                 |
