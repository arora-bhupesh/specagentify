# Secrets inventory

Every secret specagentify uses, **by name only**. Never put a value in this
file, in an `env.example`, in logs or in a commit. Controls are in
[security-checklist.md](./security-checklist.md).

**Update when** a secret-type env var, key, token or credential is added,
changed or removed. The
[`security-gate`](../../.agents/skills/security-gate/SKILL.md) blocks a story
that changes secrets without updating this file.

## Current secrets

Env vars are validated at boot by `apps/api/src/config/env.ts`; templates live
in `apps/api/env.example`, `apps/web/env.example` and
`packages/database/env.example`.

| Name                                                                  | Purpose                                                          | Stored in                                                             | Read by                                        | Rotation                                                                                                                                  | Blast radius if leaked                                                                                      |
| --------------------------------------------------------------------- | ---------------------------------------------------------------- | --------------------------------------------------------------------- | ---------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------- |
| `DATABASE_URL`                                                        | Pooled Postgres connection (includes password)                   | Deployment env / secret manager; local `.env`                         | API, Prisma                                    | Rotate the DB password in Supabase/Postgres, update env, restart                                                                          | Full read/write of all tenants' data (encrypted fields stay sealed)                                         |
| `DIRECT_URL`                                                          | Direct Postgres connection for migrations                        | Release pipeline env; local `.env`                                    | `prisma migrate deploy`                        | Same as `DATABASE_URL`                                                                                                                    | Same as `DATABASE_URL`, plus schema changes                                                                 |
| `SECRETS_ENCRYPTION_KEYS`                                             | SecretBox data keys (`kid` → base64 32-byte key)                 | Deployment env / secret manager (later KMS)                           | API (`StaticKeyProvider`)                      | Add a new `kid`, set `SECRETS_ACTIVE_KID` to it, re-seal stored secrets (job: SEC-DATA-03), then remove the old `kid`                     | With a DB dump: decrypts every stored upstream credential                                                   |
| `SECRETS_ACTIVE_KID`                                                  | Which key id seals new data (not secret itself)                  | Deployment env                                                        | API                                            | Changed as part of key rotation                                                                                                           | None alone                                                                                                  |
| `SUPABASE_JWT_SECRET`                                                 | HS256 JWT verification — **local dev only**                      | Local `.env` only; refused in production                              | API (`JwtVerifierService`)                     | Regenerate in the local Supabase project                                                                                                  | Local only: forge local tokens. Production uses JWKS (no shared secret)                                     |
| `AWS_ACCESS_KEY_ID`                                                   | S3 access key id (optional; prefer IAM roles)                    | Deployment env; LocalStack dummy locally                              | API (`StorageService`)                         | Rotate in IAM with the secret below; prefer task/instance roles so neither is set                                                         | Paired with the secret: bucket access per the IAM policy                                                    |
| `AWS_SECRET_ACCESS_KEY`                                               | S3 secret access key (optional; prefer IAM roles)                | Deployment env; LocalStack dummy locally                              | API (`StorageService`)                         | Rotate in IAM; deactivate the old key after deploy                                                                                        | Read/write uploaded specs in the bucket (scope of the IAM policy)                                           |
| `RABBITMQ_URL`                                                        | Broker connection (includes user and password)                   | Deployment env / secret manager; local `.env`                         | Worker only (never the API)                    | Rotate the broker user's password (CloudAMQP console or `rabbitmqctl change_password`), update env, restart workers                       | Read, publish or delete job messages (refs only, no tenant data); DoS of background work                    |
| `LLM_API_KEY`                                                         | AI provider key for tool suggestions and evaluations (optional)  | Deployment env / secret manager; local `.env`                         | API (only whether it is set), worker (calls)   | Create a new key at the provider, update env, restart API and worker, then revoke the old key                                             | Spending on the provider account; no access to our data                                                     |
| `API_KEY_PEPPER` (+ `API_KEY_PEPPER_VERSION`)                         | HMAC pepper for agent API key hashes (base64, ≥ 32 bytes)        | Deployment env / secret manager; dev uses a fixed built-in pepper     | API                                            | Not rotatable in place yet: changing it invalidates every key (`PEPPER_VERSION` refusals). Bump the version and ask owners to rotate keys | With a database dump: offline guessing of key secrets is still infeasible (256-bit secrets); alone: nothing |
| Upstream credentials (`UpstreamAuthProfile.secretSealed`)             | Tenant API keys, tokens, passwords sent to upstream APIs         | Postgres, sealed (AES-256-GCM, AAD `UpstreamAuthProfile:<id>:secret`) | API (seal), S09 calls (open)                   | Rotated by the tenant; re-sealed under a new key by the daily rotation job                                                                | Calls to that tenant's upstream as the tenant                                                               |
| Encrypted activity payloads (`ToolInvocation.input/output` `$sealed`) | Call arguments and results of projects with `encryptPayloads` on | Postgres, sealed (AAD `ToolInvocation:<id>:input` or `…:output`)      | API (seal on record, open for payload readers) | Not re-sealed: keep a retired encryption key for at least the longest activity retention (365 days)                                       | That project's logged (already redacted) payloads                                                           |
| `VITE_SUPABASE_ANON_KEY`                                              | Supabase public anon key                                         | Web build env                                                         | Browser                                        | Rotate in Supabase if abused                                                                                                              | **Public by design**; safety relies on Supabase RLS and our API authz                                       |

Production compose (`docker-compose.prod.yml`) reads every secret above from
`.env.deploy` on the host: gitignored, created from `infra/deploy/env.example`
(blanks and `openssl rand -base64 32` hints only), readable only by the deploy
user, with a copy kept in the secret manager. The web build gets only public
values (`PUBLIC_API_URL`, `SUPABASE_URL`, `SUPABASE_ANON_KEY`).

Not secrets (listed so nobody treats them as such): `SUPABASE_URL`,
`VITE_SUPABASE_URL`, `SUPABASE_JWT_AUDIENCE`, `OTEL_EXPORTER_OTLP_ENDPOINT`,
`AWS_REGION`, `S3_BUCKET`. `INTEGRATION_DATABASE_URL` and `INTEGRATION_RABBITMQ_URL` in CI point at
throwaway service containers with fixed test credentials.

## Planned secrets

| Name / kind           | Purpose                                        | Stored in                    | Story |
| --------------------- | ---------------------------------------------- | ---------------------------- | ----- |
| Upstream OAuth tokens | Access/refresh tokens for tenant upstream APIs | Postgres, sealed (SecretBox) | S08   |

## Handling rules

- Generate keys with a CSPRNG, e.g. `openssl rand -base64 32`.
- Production secrets come from the platform's secret manager, never from files
  baked into images (`.env` is gitignored and excluded from Docker builds).
- Never log, return or audit a secret; refer to it by name. Logs redact
  secret-like fields (SEC-DATA-05) and audit metadata rejects them
  (SEC-AUDIT-01).
- A leaked secret is rotated first, then investigated.
