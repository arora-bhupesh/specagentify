# Security checklist

The control register for specagentify: every security control we rely on, its
status, and the code or test that proves it. Paired with
[threat-model.md](./threat-model.md) (what we defend against, entry points) and
[secrets.md](./secrets.md) (secret inventory).

Checked at the end of every story by the
[`security-gate`](../../.agents/skills/security-gate/SKILL.md) skill.

## Baselines

- OWASP ASVS 5.0, Level 2
- OWASP API Security Top 10 (2023)
- OWASP Top 10 for LLM Applications (2025)
- MCP specification — Authorization and Security Best Practices (latest stable
  revision at implementation time)

## Rules

- **Update in the same diff** as the code that adds, implements, weakens or
  defers a control.
- **Status:** `done` needs an evidence path that exists (prefer a test).
  `planned` needs an owning story. `n/a` needs a reason. Partial work is
  `planned` with a note.
- **IDs** are `SEC-<AREA>-<nn>` and never reused. Retire a control by marking it
  `n/a` with the reason.

## Control register

Story IDs: S01 platform baseline (merged), S02 workspaces/RBAC/projects (in
progress), later stories as named in the product plan.

### AUTHN — authentication

| ID           | Control                                                                                                 | Status  | Evidence                                                                                       | Story |
| ------------ | ------------------------------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------- | ----- |
| SEC-AUTHN-01 | Supabase JWT verified via JWKS with pinned asymmetric algs, `iss`, `aud`, `exp`/`nbf` + skew            | done    | `apps/api/src/auth/jwt-verifier.service.ts`, `apps/api/src/auth/jwt-verifier.service.spec.ts`  | S01   |
| SEC-AUTHN-02 | HS256 shared-secret verification refused in production (local only)                                     | done    | `apps/api/src/config/env.ts`, `apps/api/src/config/env.spec.ts`                                | S01   |
| SEC-AUTHN-03 | Auth bypass impossible in production: API refuses `DISABLE_AUTH`, web build refuses `VITE_DISABLE_AUTH` | done    | `apps/api/src/config/env.spec.ts`, `apps/web/vite.config.ts`                                   | S01   |
| SEC-AUTHN-04 | Global authentication guard: every route needs a session unless `@Public()`                             | done    | `apps/api/src/auth/supabase-auth.guard.ts`, `apps/api/test/integration/auth-guard.int-spec.ts` | S01   |
| SEC-AUTHN-05 | MFA enforcement per workspace (reject tokens below required `aal`)                                      | planned | —                                                                                              | S18   |
| SEC-AUTHN-06 | Agent API keys: checksummed format, HMAC-hashed with pepper, scoped, expiring, revocable                | planned | —                                                                                              | S10   |
| SEC-AUTHN-07 | MCP OAuth 2.1 resource server: protected resource metadata, audience/resource binding                   | planned | —                                                                                              | S19   |

### AUTHZ — authorization and tenancy

| ID           | Control                                                                                        | Status  | Evidence                                                                                              | Story   |
| ------------ | ---------------------------------------------------------------------------------------------- | ------- | ----------------------------------------------------------------------------------------------------- | ------- |
| SEC-AUTHZ-01 | Deny-by-default authz guard: each route is `@Public`, `@Authenticated` or `@RequirePermission` | done    | `apps/api/src/authz/authz.guard.ts`, `apps/api/src/authz/authz.guard.spec.ts`                         | S02     |
| SEC-AUTHZ-02 | Route inventory test fails when a route has no access declaration                              | done    | `apps/api/test/integration/route-inventory.int-spec.ts`                                               | S02     |
| SEC-AUTHZ-03 | RBAC matrix has one source in shared; API enforces, web only hides/disables                    | done    | `packages/shared/src/authz/permissions.ts`, `packages/shared/src/__tests__/permissions.test.ts`       | S02     |
| SEC-AUTHZ-04 | Non-members get 404 (no existence leak); members without the permission get 403                | done    | `apps/api/src/authz/authz.guard.ts`, `apps/api/src/authz/authz.guard.spec.ts`                         | S02     |
| SEC-AUTHZ-05 | Tenant-isolation suite generated from the route inventory (user B can't reach user A's ids)    | done    | `apps/api/test/integration/tenant-isolation/tenant-isolation.int-spec.ts`                             | S02     |
| SEC-AUTHZ-06 | Prisma tenant guard: queries on tenant models must be scoped by `workspaceId`                  | done    | `apps/api/src/prisma/tenant-guard.extension.ts`, `apps/api/src/prisma/tenant-guard.extension.spec.ts` | S02     |
| SEC-AUTHZ-07 | Postgres row-level security as defense in depth                                                | planned | — (evaluate after M3)                                                                                 | post-M3 |

### DATA — data protection

| ID          | Control                                                                                                               | Status  | Evidence                                                                                                            | Story  |
| ----------- | --------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------------------- | ------ |
| SEC-DATA-01 | Secrets at rest sealed with AES-256-GCM, AAD `<model>:<rowId>:<field>`, key ids                                       | done    | `apps/api/src/common/crypto/secret-box.service.ts`, `apps/api/src/common/crypto/secret-box.service.spec.ts`         | S01    |
| SEC-DATA-02 | Encryption keys required in production; active key id must exist                                                      | done    | `apps/api/src/config/env.ts`, `apps/api/src/config/env.spec.ts`                                                     | S01    |
| SEC-DATA-03 | Key rotation job re-seals data under the active key                                                                   | planned | —                                                                                                                   | S07    |
| SEC-DATA-04 | Credentials are write-only on the wire (never returned by the API)                                                    | planned | —                                                                                                                   | S07    |
| SEC-DATA-05 | Logs redact auth headers, cookies, idempotency keys and secret-like fields; query strings dropped                     | done    | `apps/api/src/common/logging/logger.config.ts`, `apps/api/src/common/logging/logger.config.spec.ts`                 | S01    |
| SEC-DATA-06 | Server errors recorded on OTel spans only (no request bodies, headers or query strings); no third-party error tracker | done    | `apps/api/src/common/filters/http-exception.filter.ts`, `apps/api/src/common/filters/http-exception.filter.spec.ts` | S01    |
| SEC-DATA-07 | Upload keys namespaced by workspace + random UUID; presigned URLs live ≤ 5 minutes                                    | done    | `apps/api/src/storage/storage.service.ts`                                                                           | S02    |
| SEC-DATA-08 | Bucket private with server-side encryption (SSE-S3/KMS)                                                               | planned | — (infrastructure config)                                                                                           | deploy |
| SEC-DATA-09 | Invocation payloads redacted, size-capped, retention-limited; Viewers see metadata only                               | planned | —                                                                                                                   | S12    |
| SEC-DATA-10 | Account deletion removes workspace data; JSON data export                                                             | planned | —                                                                                                                   | S18    |

### NET — network and transport

| ID         | Control                                                                                                                             | Status  | Evidence                                                                                                | Story   |
| ---------- | ----------------------------------------------------------------------------------------------------------------------------------- | ------- | ------------------------------------------------------------------------------------------------------- | ------- |
| SEC-NET-01 | All outbound HTTP via SafeHttpClient: scheme allowlist, DNS check, private/metadata ranges blocked per hop, redirect/time/size caps | done    | `apps/api/src/common/net/safe-http-client.spec.ts`, `apps/api/src/common/net/address-policy.spec.ts`    | S01     |
| SEC-NET-02 | `OUTBOUND_ALLOW_PRIVATE` refused in production                                                                                      | done    | `apps/api/src/config/env.ts`, `apps/api/src/config/env.spec.ts`                                         | S01     |
| SEC-NET-03 | Per-project egress allowlist: project calls only reach its environments' hosts                                                      | done    | `apps/api/src/projects/project-egress.policy.ts`, `apps/api/src/projects/project-egress.policy.spec.ts` | S02     |
| SEC-NET-04 | CORS explicit origin allowlist; wildcard refused (credentials on)                                                                   | done    | `apps/api/src/configure-app.ts`, `apps/api/src/config/env.ts`                                           | S01     |
| SEC-NET-05 | API security headers (helmet)                                                                                                       | done    | `apps/api/src/configure-app.ts`                                                                         | S01     |
| SEC-NET-06 | Web CSP without inline scripts, `frame-ancestors 'none'`, `X-Frame-Options: DENY`                                                   | done    | `apps/web/security-headers.conf`, `apps/web/nginx.conf`                                                 | S02     |
| SEC-NET-07 | Global rate limit (120 requests/min per client); health exempt                                                                      | done    | `apps/api/src/app.module.ts`                                                                            | S01     |
| SEC-NET-08 | Rate limits per user, API key and tool; stricter on auth-sensitive routes                                                           | planned | —                                                                                                       | S10/S11 |
| SEC-NET-09 | `trust proxy` set explicitly so client IPs (limits, audit) are real                                                                 | done    | `apps/api/src/config/env.ts`, `apps/api/src/configure-app.ts`                                           | S01     |
| SEC-NET-10 | `/mcp` validates the `Origin` header (DNS rebinding) and rejects non-allowlisted browser origins                                    | planned | —                                                                                                       | S11     |

### INPUT — input handling and errors

| ID           | Control                                                                             | Status  | Evidence                                                                                                                                                                                                 | Story   |
| ------------ | ----------------------------------------------------------------------------------- | ------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- |
| SEC-INPUT-01 | Request bodies and queries validated with shared Zod schemas (`ZodValidationPipe`)  | done    | `apps/api/src/common/pipes/zod-validation.pipe.ts`, `apps/api/src/common/pipes/zod-validation.pipe.spec.ts`                                                                                              | S01     |
| SEC-INPUT-02 | Write schemas are strict objects (unknown keys rejected) with string length caps    | done    | `packages/shared/src/projects/project.schema.ts`, `packages/shared/src/workspaces/workspace.schema.ts`, `packages/shared/src/storage/storage.schema.ts`, `packages/shared/src/__tests__/schemas.test.ts` | S02     |
| SEC-INPUT-03 | JSON body limit 1 MB                                                                | done    | `apps/api/src/configure-app.ts`                                                                                                                                                                          | S01     |
| SEC-INPUT-04 | Pagination has a server-side max page size                                          | done    | `packages/shared/src/common/pagination.ts`, `packages/shared/src/__tests__/pagination.test.ts`                                                                                                           | S01     |
| SEC-INPUT-05 | Errors are generic: no stack traces, SQL or internals; request id for correlation   | done    | `apps/api/src/common/filters/http-exception.filter.ts`, `apps/api/src/common/filters/http-exception.filter.spec.ts`                                                                                      | S01     |
| SEC-INPUT-06 | Idempotency keys make retried writes safe                                           | done    | `apps/api/src/common/idempotency/idempotency.service.ts`, `apps/api/test/integration/idempotency.int-spec.ts`                                                                                            | S01     |
| SEC-INPUT-07 | Spec parsing: size cap, YAML safe load, external `$ref` off, alias/recursion limits | planned | — (engine limits live in `packages/tool-engine/src/schema/clone.ts`; size cap, YAML, external `$ref` are S05)                                                                                            | S05     |
| SEC-INPUT-08 | User- or LLM-supplied markdown is sanitized; no raw HTML rendering                  | planned | — (no HTML rendering of such content yet)                                                                                                                                                                | S06/S15 |

### MCP — tools served to LLM agents

| ID         | Control                                                                                                                                                                                                                                                              | Status  | Evidence                                                                                                                                                                                      | Story       |
| ---------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------- |
| SEC-MCP-01 | Tool poisoning: import-time linter flags instruction-like text, hidden Unicode, length; flagged tools disabled until reviewed                                                                                                                                        | planned | — (lint rules ship in `packages/tool-engine/src/lint/security.ts`; import wiring + disable-until-reviewed are S05/S06)                                                                        | S05/S06     |
| SEC-MCP-02 | Rug pull: re-import is a reviewed diff; definition changes bump `toolsVersion`                                                                                                                                                                                       | planned | — (`contentHash` / `definitionHash` ship in `packages/tool-engine`; reviewed diff + `toolsVersion` are S05)                                                                                   | S05         |
| SEC-MCP-03 | Confused deputy: credentials scoped to projects/toolsets with read/write capability scopes                                                                                                                                                                           | planned | —                                                                                                                                                                                             | S10/S19/S20 |
| SEC-MCP-04 | Destructive tools: `destructiveHint`, read-only keys, guardrail policies, optional confirmation                                                                                                                                                                      | planned | —                                                                                                                                                                                             | S11/S13     |
| SEC-MCP-05 | Upstream responses size-capped and structured; optional hooks strip free text                                                                                                                                                                                        | planned | —                                                                                                                                                                                             | S09/S14     |
| SEC-MCP-06 | No token passthrough: agent credentials never forwarded upstream                                                                                                                                                                                                     | planned | —                                                                                                                                                                                             | S09         |
| SEC-MCP-07 | Stateless MCP; any session id is random, bound to the principal, never used for auth                                                                                                                                                                                 | planned | —                                                                                                                                                                                             | S11         |
| SEC-MCP-08 | Our LLM calls set `max_tokens` and timeouts, have budgets, and produce proposals a human approves                                                                                                                                                                    | planned | —                                                                                                                                                                                             | S15         |
| SEC-MCP-09 | Tool engine treats spec text as untrusted: sanitised on ingest (NFC, control/invisible characters stripped), `__proto__`/`constructor`/`prototype` keys never copied, depth/property/operation limits, cycle-safe                                                    | done    | `packages/tool-engine/src/util/text.ts`, `packages/tool-engine/src/schema/clone.ts`, `packages/tool-engine/src/schema/schema.test.ts`, `packages/tool-engine/test/property.test.ts`           | S03         |
| SEC-MCP-10 | Upstream requests are built only from the argument map: base URL comes from the environment, path values percent-encoded (`.`/`..` rejected), header names validated and forbidden headers/CRLF rejected, body pointers cannot pollute prototypes, multipart refused | done    | `packages/tool-engine/src/args/build-http-request.ts`, `packages/tool-engine/src/args/pointer.ts`, `packages/tool-engine/src/args/args.test.ts`, `packages/tool-engine/test/property.test.ts` | S03         |

### AUDIT — audit and detection

| ID           | Control                                                                                                                     | Status  | Evidence                                                                                                                                      | Story                   |
| ------------ | --------------------------------------------------------------------------------------------------------------------------- | ------- | --------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------- |
| SEC-AUDIT-01 | `AuditService.record()` writes actor, workspace, action, target, request context; rejects secret-like or oversized metadata | done    | `apps/api/src/audit/audit.service.ts`, `apps/api/src/audit/audit-metadata.spec.ts`, `apps/api/test/integration/audit.int-spec.ts`             | S01                     |
| SEC-AUDIT-02 | Workspace, project and environment changes emit audit events                                                                | done    | `apps/api/src/projects/projects.service.ts`, `apps/api/src/projects/environments.service.ts`, `apps/api/src/workspaces/workspaces.service.ts` | S02                     |
| SEC-AUDIT-03 | Member/role, API key, credential, import, tool definition, policy/hook, export and deletion events                          | planned | —                                                                                                                                             | S05/S07/S10/S13/S14/S18 |
| SEC-AUDIT-04 | Audit log append-only in production (no UPDATE/DELETE grant), 1-year retention                                              | planned | —                                                                                                                                             | S18                     |
| SEC-AUDIT-05 | Alerts on 401 spikes and new IP ranges per key                                                                              | planned | —                                                                                                                                             | S21                     |

### SUPPLY — supply chain, CI and containers

| ID            | Control                                                                         | Status  | Evidence                                                                                                         | Story  |
| ------------- | ------------------------------------------------------------------------------- | ------- | ---------------------------------------------------------------------------------------------------------------- | ------ |
| SEC-SUPPLY-01 | Secret scanning with push protection (GitHub, replaces gitleaks in CI)          | done    | GitHub repo settings → Code security                                                                             | S01    |
| SEC-SUPPLY-02 | `pnpm audit --prod --audit-level high` fails CI                                 | done    | `.github/workflows/ci.yml`                                                                                       | S01    |
| SEC-SUPPLY-03 | CodeQL analysis for JS/TS                                                       | done    | `.github/workflows/codeql.yml`                                                                                   | S01    |
| SEC-SUPPLY-04 | Trivy image scan and CycloneDX SBOM artifact for both images                    | planned | — (moved out of PR CI; add to the release workflow)                                                              | deploy |
| SEC-SUPPLY-05 | Third-party GitHub Actions pinned by SHA; workflows default to `contents: read` | done    | `.github/workflows/ci.yml`, `.github/actions/setup/action.yml`                                                   | S01    |
| SEC-SUPPLY-06 | Automated dependency update PRs                                                 | planned | — (`renovate.json` removed: the app was never installed; enable Dependabot security updates or install Renovate) | S01    |
| SEC-SUPPLY-07 | Containers run as non-root with healthchecks                                    | done    | `apps/api/Dockerfile`, `apps/web/Dockerfile`                                                                     | S01    |
| SEC-SUPPLY-08 | Read-only root filesystem in deployment                                         | planned | — (no deployment manifests yet)                                                                                  | deploy |

## Per-story Definition of Done

Every story, checked by `security-gate`:

- [ ] Every new route is `@Public`, `@Authenticated` or `@RequirePermission`,
      and the route inventory test passes (SEC-AUTHZ-01, SEC-AUTHZ-02).
- [ ] The tenant-isolation suite covers the new routes (SEC-AUTHZ-05).
- [ ] New secrets are sealed with AAD, never returned, redacted in logs
      (SEC-DATA-01, SEC-DATA-04, SEC-DATA-05).
- [ ] New inputs have shared Zod schemas with length limits; strict objects on
      writes (SEC-INPUT-01, SEC-INPUT-02).
- [ ] New egress goes through SafeHttpClient (SEC-NET-01).
- [ ] Security-relevant actions emit audit events (SEC-AUDIT-01).
- [ ] Error responses leak no stack traces, SQL or other tenants' data
      (SEC-INPUT-05, SEC-AUTHZ-04).
- [ ] `docs/security/` is updated in the same diff.
