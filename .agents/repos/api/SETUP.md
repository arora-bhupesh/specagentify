# API (`apps/api`) — setup

Package: `@specagentify/api` — NestJS 11 HTTP API, global prefix `/api`.

## Env

Copy `apps/api/env.example` → `apps/api/.env` (every variable is documented
there). The API validates env at boot and **refuses to start in production**
with `DISABLE_AUTH=true`, `OUTBOUND_ALLOW_PRIVATE=true`, an HS256
`SUPABASE_JWT_SECRET`, missing `SUPABASE_URL`, missing
`SECRETS_ENCRYPTION_KEYS`, or `CORS_ORIGIN=*` — all problems are listed at once.

## Scripts

```bash
pnpm --filter @specagentify/api dev
pnpm --filter @specagentify/api test               # unit (Jest)
pnpm --filter @specagentify/api test:integration   # real Postgres, see below
pnpm --filter @specagentify/api build
```

### Integration tests

`test/integration/**/*.int-spec.ts` boot the real `AppModule` against Postgres.
Each run migrates a throwaway schema (`it_<id>`) and drops it afterwards
(`KEEP_INTEGRATION_SCHEMA=1` keeps it for inspection). Defaults to the
compose database (`pnpm db:up`); override with `INTEGRATION_DATABASE_URL`.
Use `createTestApp([TestController])` to mount test-only controllers.

## Security primitives (S01) — use these, don't re-invent them

| Need                      | Use                                                                            | Notes                                                                                                                                                                                                       |
| ------------------------- | ------------------------------------------------------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Expected error            | `throw new AppException('NOT_FOUND', { details, headers })`                    | Codes live in `@specagentify/shared` `errorCodes`; add new codes there. Every error body has `code`, `message`, `requestId`, optional `hint`/`details`.                                                     |
| Validate input            | `new ZodValidationPipe(sharedSchema)`                                          | 400 `VALIDATION_FAILED` with `details.fieldErrors` keyed by dotted path.                                                                                                                                    |
| Who is calling            | `@CurrentPrincipal()`                                                          | `Principal` (user today; API key / OAuth client later).                                                                                                                                                     |
| Store a secret            | `SecretBoxService.seal(value, secretAad('Model', rowId, 'field'))`             | AES-256-GCM; ciphertext is bound to row + field. Never return secrets; expose `hint()` only. `needsRotation()` flags old key ids.                                                                           |
| Call an external URL      | `SafeHttpClient.request({ url, egress: { purpose, workspaceId, projectId } })` | https only (http in dev), private/metadata IPs blocked after DNS, redirects re-checked, credentials dropped cross-origin, timeout + size caps. Register tenant allowlists via the `EGRESS_POLICY` provider. |
| Security-relevant action  | `AuditService.record({ action, target, metadata }, tx)`                        | Pass the transaction so audit commits with the change. Add actions to `auditActions` in shared. Metadata must be a summary: secret-looking keys/values are rejected. Table is append-only (DB trigger).     |
| Retry-safe mutation       | `@Idempotent()` on the handler                                                 | Requires `Idempotency-Key` (≤128 chars); same key + same request replays (`Idempotent-Replayed: true`); different request → 409.                                                                            |
| List endpoint             | `paginationQuerySchema` + `keysetArgs()` / `toPage()`                          | Opaque cursors; stable `(sortField, id)` ordering.                                                                                                                                                          |
| Readiness of a dependency | `HealthService.register('name', check)`                                        | `/api/health/live` (process) vs `/api/health/ready` (deps, 503 when degraded).                                                                                                                              |

### Encryption keys

```bash
openssl rand -base64 32
```

Rotation: add a new key id to `SECRETS_ENCRYPTION_KEYS`, set
`SECRETS_ACTIVE_KID` to it, deploy; old ciphertext still opens. A re-encrypt
job (S04) rewrites rows where `needsRotation()` is true; then remove the old key.

### Observability

All optional and off when unset: `OTEL_EXPORTER_OTLP_ENDPOINT` (traces for
HTTP, Express, Nest, Prisma; outbound calls traced by `SafeHttpClient` with
host/status only), `SENTRY_DSN` (errors only, no PII collection). Logs are
JSON (pino) with `traceId` when tracing is on; auth headers, cookies,
idempotency keys, common secret fields and query strings are redacted.

## Container

`apps/api/Dockerfile` builds a production image: non-root `node` user,
production dependencies only, npm/corepack removed, `HEALTHCHECK` on
`/api/health/live`, no runtime writes — run with `--read-only --cap-drop ALL`.
Run migrations as a separate release step (`prisma migrate deploy`), not on
container start.

Skills: `nestjs-standards`, `prisma-postgres`. Learnings: [`.agents/repos/api/LESSONS.md`](./LESSONS.md).
