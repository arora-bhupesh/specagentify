# Monorepo foundation design

**Status:** Approved for implementation  
**Date:** 2026-12-04

## Goal

Scaffold a pnpm + Turborepo monorepo for specagentify: React/Vite web, NestJS API, Prisma/PostgreSQL, shared Zod contracts, Supabase JWT auth (with optional local auth bypass), S3 storage (LocalStack locally / AWS in prod), Docker Compose for local infra, and production Docker images.

## Architecture

- **HTTP only** between `apps/web` and `apps/api` (`/api/*`).
- **Packages:** `@specagentify/shared` (Zod + types), `@specagentify/database` (Prisma).
- **Auth:** Supabase Auth on the client; API verifies JWT via JWKS (`jose`) or optional HS256 secret. Local dev may set `VITE_DISABLE_AUTH` + `DISABLE_AUTH` to inject `DEV_AUTH_USER` from shared — never in production.
- **DB:** Prisma schema in `packages/database`; `User.id` matches Supabase `auth.users.id` (UUID).
- **Files:** API generates presigned S3 PUT URLs; bucket/CORS configured via env (LocalStack init script locally).

## Package boundaries

| Package             | May import                                       | Must not                              |
| ------------------- | ------------------------------------------------ | ------------------------------------- |
| `apps/web`          | `@specagentify/shared`                           | `@specagentify/database`, Nest/Prisma |
| `apps/api`          | `@specagentify/shared`, `@specagentify/database` | `apps/web`                            |
| `packages/shared`   | zod, tslib                                       | apps                                  |
| `packages/database` | prisma                                           | apps                                  |

## Validation

Single source: Zod in `packages/shared`. Web: react-hook-form + zodResolver. API: `ZodValidationPipe` on bodies/queries.

## Auth design

| Mode          | Web                      | API                 | Behavior                                  |
| ------------- | ------------------------ | ------------------- | ----------------------------------------- |
| Production    | Supabase client          | JWT verify          | Bearer token required on protected routes |
| Local bypass  | `VITE_DISABLE_AUTH=true` | `DISABLE_AUTH=true` | `DEV_AUTH_USER`; no Supabase              |
| Public routes | —                        | `@Public()`         | e.g. `GET /api/health`                    |

**Guardrails:** API exits on `NODE_ENV=production` + `DISABLE_AUTH=true`. Web build fails if `VITE_DISABLE_AUTH=true` in production mode.

## Data model

```prisma
model User {
  id          String   @id @db.Uuid
  email       String   @unique
  displayName String?
  avatarUrl   String?
  createdAt   DateTime @default(now())
  updatedAt   DateTime @updatedAt
}
```

**Migrations:** `prisma migrate dev` locally; `prisma migrate deploy` in release. Use `DATABASE_URL` (pooled) and `DIRECT_URL` for migrate when using Supabase.

## Environment matrix

### `apps/web` (client only `VITE_*`)

| Variable                 | Required when | Notes                      |
| ------------------------ | ------------- | -------------------------- |
| `VITE_API_BASE_URL`      | optional      | default `/api` (dev proxy) |
| `VITE_SUPABASE_URL`      | auth on       | Supabase project URL       |
| `VITE_SUPABASE_ANON_KEY` | auth on       | public anon key            |
| `VITE_DISABLE_AUTH`      | optional      | `true` local only          |

### `apps/api`

| Variable                                     | Required when  | Notes                        |
| -------------------------------------------- | -------------- | ---------------------------- |
| `PORT`                                       | optional       | default 3000                 |
| `NODE_ENV`                                   | yes            | `development` / `production` |
| `DATABASE_URL`                               | yes            | Postgres                     |
| `DIRECT_URL`                                 | migrate        | direct connection            |
| `CORS_ORIGIN`                                | yes            | e.g. `http://localhost:5173` |
| `SUPABASE_URL`                               | auth on        | JWKS URL derived             |
| `SUPABASE_JWT_SECRET`                        | optional       | HS256 fallback               |
| `DISABLE_AUTH`                               | optional       | `true` non-prod only         |
| `AWS_REGION`, `S3_BUCKET`                    | storage        |                              |
| `S3_ENDPOINT`, `S3_FORCE_PATH_STYLE`         | LocalStack     | dev only                     |
| `AWS_ACCESS_KEY_ID`, `AWS_SECRET_ACCESS_KEY` | LocalStack/dev | omit for IAM role in prod    |

## API surface (foundation)

- `GET /api/health` — public, DB ping
- `GET /api/auth/me` — protected, upsert user from JWT claims or dev user
- `POST /api/storage/presign-upload` — protected, presigned PUT

## Error shape

`ApiErrorResponse`: `{ statusCode, message, code?, requestId?, details? }` from `@specagentify/shared`.

## Local infrastructure

- Docker Compose: Postgres 16, LocalStack S3
- Init script creates bucket `specagentify-local` + CORS for `http://localhost:5173`

## Deployment

- Separate Dockerfiles for web (nginx static) and API (Node)
- CI: typecheck, lint, test, build on PR/push to `main`

## Test strategy

- **shared:** Vitest on schema parsing
- **api:** Jest unit tests for pipe, auth guard/dev bypass, health, auth service
- **web:** Vitest + RTL for env bypass and form validation
- E2E with auth disabled: manual or future Playwright using `DISABLE_AUTH`

## Out of scope (foundation)

- RBAC beyond authenticated user
- Email flows, password reset UI polish
- Production Supabase/ECS/K8s manifests (env-only Docker for now)
