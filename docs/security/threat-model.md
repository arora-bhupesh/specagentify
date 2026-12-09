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
    Worker["Workers / scheduler"]
  end

  subgraph Data["Data stores"]
    PG[("Postgres<br/>Prisma + tenant guard")]
    S3[("S3 bucket<br/>presigned uploads")]
  end

  subgraph ThirdParty["Third parties"]
    Supa["Supabase Auth + JWKS"]
    Upstream["Tenant upstream APIs"]
    Obs["OTel collector / Sentry"]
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
  Agent -.->|"/mcp API key or OAuth"| API
  Worker -.-> PG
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

## Entry points

All API routes are under `/api`. "Permission" routes resolve the active
workspace from the `x-workspace-id` header (or the `:id` param where noted) and
check membership + role.

| Entry point                                              | Access                                    | Input (shared Zod schema)    |
| -------------------------------------------------------- | ----------------------------------------- | ---------------------------- |
| `GET /api/health/live`                                   | public (not rate limited)                 | —                            |
| `GET /api/health/ready`                                  | public (not rate limited)                 | —                            |
| `GET /api/auth/me`                                       | authenticated                             | —                            |
| `GET /api/workspaces`                                    | authenticated (own memberships)           | —                            |
| `PATCH /api/workspaces/:id`                              | `workspace:manage` (workspace from `:id`) | `updateWorkspaceSchema`      |
| `POST /api/workspaces/:id/activate`                      | `workspace:read` (workspace from `:id`)   | —                            |
| `GET /api/projects`                                      | `workspace:read`                          | `projectListQuerySchema`     |
| `GET /api/projects/trash`                                | `workspace:read`                          | —                            |
| `POST /api/projects`                                     | `projects:write`                          | `createProjectSchema`        |
| `GET /api/projects/:slug`                                | `workspace:read`                          | —                            |
| `PATCH /api/projects/:slug`                              | `projects:write`                          | `updateProjectSchema`        |
| `DELETE /api/projects/:slug`                             | `projects:write`                          | —                            |
| `POST /api/projects/:slug/restore`                       | `projects:write`                          | —                            |
| `POST /api/projects/:slug/change-slug`                   | `projects:write`                          | `changeProjectSlugSchema`    |
| `GET /api/projects/:slug/environments`                   | `workspace:read`                          | —                            |
| `POST /api/projects/:slug/environments`                  | `projects:write`                          | `createEnvironmentSchema`    |
| `PATCH /api/projects/:slug/environments/:environmentId`  | `projects:write`                          | `updateEnvironmentSchema`    |
| `DELETE /api/projects/:slug/environments/:environmentId` | `projects:write`                          | —                            |
| `POST /api/storage/presign-upload`                       | `import:run`                              | `presignUploadRequestSchema` |

`packages/tool-engine` is a library with no entry points; the API routes that
call it arrive with S05 (import) and S09/S11 (execution, MCP).

Non-HTTP entry points: none yet. Planned: `/mcp/*` (S11), RabbitMQ consumers
and scheduler (S04), Supabase auth webhook (S18).

Source of truth is the code; the route inventory test (SEC-AUTHZ-02) lists every
route with its access. To compare:

```bash
grep -rnE "@(Controller|Get|Post|Put|Patch|Delete)\(" apps/api/src --exclude='*.spec.ts'
```

## Threats

| ID    | Threat                                                                                                                                            | Controls                                               | Residual risk                                                                                        | Story       |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------ | ---------------------------------------------------------------------------------------------------- | ----------- |
| TM-01 | Forged or confused JWT (`none`, HS/RS confusion, wrong issuer/audience)                                                                           | SEC-AUTHN-01, SEC-AUTHN-02                             | Low                                                                                                  | S01         |
| TM-02 | Auth bypass flag left on in production                                                                                                            | SEC-AUTHN-03                                           | Low                                                                                                  | S01         |
| TM-03 | Route shipped without an access check                                                                                                             | SEC-AUTHN-04, SEC-AUTHZ-01, SEC-AUTHZ-02               | Low                                                                                                  | S02         |
| TM-04 | Cross-tenant read/write by guessing ids or slugs (BOLA)                                                                                           | SEC-AUTHZ-04, SEC-AUTHZ-05, SEC-AUTHZ-06               | Medium until RLS (SEC-AUTHZ-07) is evaluated                                                         | S02         |
| TM-05 | Privilege escalation within a workspace (BFLA)                                                                                                    | SEC-AUTHZ-01, SEC-AUTHZ-03                             | Low                                                                                                  | S02         |
| TM-06 | SSRF via tenant-supplied base URLs or redirects                                                                                                   | SEC-NET-01, SEC-NET-02, SEC-NET-03                     | Low; DNS rebinding between check and connect covered per hop                                         | S01/S02     |
| TM-07 | Secret leakage via logs, errors, telemetry or audit metadata                                                                                      | SEC-DATA-05, SEC-DATA-06, SEC-INPUT-05, SEC-AUDIT-01   | Low                                                                                                  | S01         |
| TM-08 | Stolen database dump exposes upstream credentials                                                                                                 | SEC-DATA-01, SEC-DATA-02, SEC-DATA-03                  | Medium until rotation job exists                                                                     | S07         |
| TM-09 | Upload abuse: overwriting another tenant's object, long-lived URLs                                                                                | SEC-DATA-07, SEC-DATA-08                               | Low; bucket policy is infrastructure                                                                 | S02         |
| TM-10 | Mass assignment / unexpected fields on writes                                                                                                     | SEC-INPUT-01, SEC-INPUT-02                             | Low (all write schemas strict)                                                                       | S02         |
| TM-11 | Resource exhaustion: large bodies, unbounded lists, request floods                                                                                | SEC-INPUT-03, SEC-INPUT-04, SEC-NET-07, SEC-NET-08     | Medium until per-user/key limits                                                                     | S10/S11     |
| TM-12 | XSS / clickjacking in the web app                                                                                                                 | SEC-NET-06, SEC-INPUT-08                               | Low; `style-src 'unsafe-inline'` remains                                                             | S02         |
| TM-13 | Compromised dependency, image or CI action                                                                                                        | SEC-SUPPLY-01 to SEC-SUPPLY-07                         | Medium (inherent)                                                                                    | S01         |
| TM-14 | Repudiation: no record of who changed what                                                                                                        | SEC-AUDIT-01, SEC-AUDIT-02, SEC-AUDIT-03, SEC-AUDIT-04 | Medium until append-only + full event coverage                                                       | S18         |
| TM-15 | Malicious OpenAPI spec (YAML bombs, external `$ref`, huge files)                                                                                  | SEC-INPUT-07                                           | Planned                                                                                              | S05         |
| TM-16 | Tool poisoning: spec text with instructions aimed at client LLMs                                                                                  | SEC-MCP-01                                             | Planned; lint rules exist (S03), wiring is S05/S06; linting can't catch everything — reviewed import | S03/S05/S06 |
| TM-17 | Rug pull: upstream spec silently changes a trusted tool                                                                                           | SEC-MCP-02                                             | Planned                                                                                              | S05         |
| TM-18 | Confused deputy / over-broad agent access                                                                                                         | SEC-MCP-03, SEC-AUTHN-06, SEC-AUTHN-07                 | Planned                                                                                              | S10/S19     |
| TM-19 | Agent triggers destructive upstream actions                                                                                                       | SEC-MCP-04                                             | Planned                                                                                              | S11/S13     |
| TM-20 | Prompt injection in upstream responses relayed to agents                                                                                          | SEC-MCP-05                                             | Planned; accepted residual risk, documented to users                                                 | S09/S14     |
| TM-21 | Agent token passed through to upstream APIs                                                                                                       | SEC-MCP-06                                             | Planned                                                                                              | S09         |
| TM-22 | MCP session hijack or DNS rebinding against `/mcp`                                                                                                | SEC-MCP-07, SEC-NET-10                                 | Planned                                                                                              | S11         |
| TM-23 | Runaway LLM cost or unreviewed AI content (enrichment)                                                                                            | SEC-MCP-08                                             | Planned                                                                                              | S15         |
| TM-24 | Hostile OpenAPI document abuses the tool engine (prototype pollution, cyclic or very deep schemas, huge documents)                                | SEC-MCP-09                                             | Low; size cap and safe parsing remain S05 (SEC-INPUT-07)                                             | S03         |
| TM-25 | LLM-supplied arguments smuggle into the upstream request (path traversal, header/CRLF injection, host or scheme change, body prototype pollution) | SEC-MCP-10                                             | Low; egress allowlist and SafeHttpClient still apply (SEC-NET-01)                                    | S03         |
