# OWASP API Security Top 10 (2023) — review checks

> Adapted from UnitOneAI/SecuritySkills
> `skills/appsec/api-security/api-top10-checklist.md` at commit
> `70bc259bb01abb3015ad2ad859ad5253cbf0bcab` (MIT). Trimmed for specagentify
> (NestJS + Zod + Prisma + Supabase JWT). Reference only: load when the gate
> touches routes, auth or outbound calls.

Upstream: <https://owasp.org/API-Security/editions/2023/en/0x11-t10/>

| ID    | Risk                                  | CWE              | Our usual control                                  |
| ----- | ------------------------------------- | ---------------- | -------------------------------------------------- |
| API1  | Broken object level authz (BOLA)      | CWE-285, CWE-639 | Workspace-scoped queries; 404 on cross-tenant ids  |
| API2  | Broken authentication                 | CWE-287, CWE-307 | JWT verifier (alg/iss/aud/exp); API keys hashed    |
| API3  | Broken object property level authz    | CWE-213, CWE-915 | Zod strict request schemas; explicit response DTOs |
| API4  | Unrestricted resource consumption     | CWE-770, CWE-400 | Body size caps, keyset pagination caps, throttler  |
| API5  | Broken function level authz (BFLA)    | CWE-285          | Global guard; `@Public()` / permission per route   |
| API6  | Unrestricted sensitive business flows | CWE-799, CWE-837 | Per-user/per-key limits on costly flows            |
| API7  | Server-side request forgery (SSRF)    | CWE-918          | SafeHttpClient + address policy + egress allowlist |
| API8  | Security misconfiguration             | CWE-16, CWE-942  | CORS allowlist, headers, generic errors            |
| API9  | Improper inventory management         | CWE-1059         | `threat-model.md` entry points match controllers   |
| API10 | Unsafe consumption of APIs            | CWE-20, CWE-295  | Treat upstream responses as untrusted; caps; TLS   |

## API1 — BOLA (horizontal access)

Any route that takes an id (path, query or body) must check the caller may
access _that_ object, not just that they are signed in.

- [ ] Prisma `where` includes the owner/tenant (`workspaceId`, `userId`), or the
      object is loaded and compared before use. Checking in the controller only
      is not enough if a service can be reached another way.
- [ ] List endpoints filter by the caller's scope.
- [ ] Cross-tenant ids return **404**, not 403 (no existence leak).
- [ ] Ids are UUIDs, not sequential.
- [ ] Storage keys derived from user input are prefixed/scoped by the caller
      (e.g. `uploads/<userId>/…`), never taken verbatim.

## API2 — Broken authentication

- [ ] JWTs verified for signature, `exp`, `iss`, `aud`, with an explicit
      algorithm allowlist (no `none`; no HS256 where asymmetric is expected).
- [ ] Tokens and keys travel in headers, never in query strings or logs.
- [ ] Brute-force-able endpoints (key creation, OAuth, anything credential
      shaped) are rate limited.
- [ ] Dev bypasses (`DISABLE_AUTH`) cannot be enabled in production.
- [ ] Service-to-service calls authenticate explicitly; no trust by network.

## API3 — Object property level authz

Two halves: returning too much (exposure) and accepting too much (mass
assignment).

- [ ] Write endpoints use shared Zod schemas with `.strict()` objects and length
      caps; request bodies are never spread into Prisma `data`.
- [ ] Responses are built from an explicit shape (shared schema/DTO), never a
      raw Prisma row. Secrets, hashes and internal fields never leave the API.
- [ ] Write-only fields (credentials) are never echoed back.

## API4 — Unrestricted resource consumption

- [ ] Request body size limit configured.
- [ ] Pagination has a server-side max page size.
- [ ] Outbound calls and DB queries have timeouts; response size capped.
- [ ] Expensive or billable operations have per-user/per-key limits.

## API5 — BFLA (vertical access)

- [ ] Every route is protected by the global guard unless explicitly
      `@Public()`; once RBAC lands, every non-public route has a permission.
- [ ] Each HTTP method is authorized on its own (GET allowed ≠ DELETE allowed).
- [ ] Deny by default; no reliance on "hidden" admin paths.

## API6 — Sensitive business flows

- [ ] Flows that are cheap to automate but costly to us (imports, tool calls,
      invitations, key creation) have per-identity velocity limits.
- [ ] High-impact actions are audited and, where needed, confirmed.

## API7 — SSRF

- [ ] All outbound HTTP goes through SafeHttpClient: scheme allowlist, DNS
      resolution, private/link-local/metadata ranges rejected (`10/8`,
      `172.16/12`, `192.168/16`, `127/8`, `169.254/16`, `::1`, `fc00::/7`),
      checked again on every redirect.
- [ ] Redirect count capped; response size and time capped.
- [ ] Tenant egress allowlist applied where a tenant controls the URL.
- [ ] Raw upstream responses are not reflected to clients unfiltered.

## API8 — Security misconfiguration

- [ ] CORS: explicit origin allowlist; never `*` with credentials.
- [ ] Security headers on responses (HSTS in prod, `nosniff`,
      `Cache-Control: no-store` on sensitive data).
- [ ] Production errors are generic: no stack, SQL, internal paths; correlate
      with a request id instead.
- [ ] Only needed HTTP methods are exposed.
- [ ] Parsers (YAML/XML/JSON) disable external entities, custom tags and
      unbounded recursion/aliases.

## API9 — Inventory

- [ ] Every controller route appears in `docs/security/threat-model.md`
      (entry points). Find routes with:
      `grep -rnE "@(Controller|Get|Post|Put|Patch|Delete|Public)\(" apps/api/src --exclude='*.spec.ts'`
- [ ] No debug/test routes reachable in production.

## API10 — Unsafe consumption of upstream APIs

Specagentify calls tenant-defined upstream APIs, so this is core.

- [ ] Upstream data is validated before it is stored, rendered or passed on.
- [ ] TLS verification never disabled (`rejectUnauthorized: false` is a fail).
- [ ] Timeouts, retry limits with backoff, response size caps on every call.
- [ ] Redirects restricted and re-validated (see API7).
- [ ] Agent credentials are never forwarded upstream; upstream auth comes only
      from stored auth profiles.

## Pitfalls

- Authentication is not authorization: a valid JWT says nothing about which
  objects the caller may touch (API1) or which operations (API5).
- Gateways can't do object-level checks; they belong in the API.
- Rate-limit more than login: data-heavy and billable endpoints are targets too.
