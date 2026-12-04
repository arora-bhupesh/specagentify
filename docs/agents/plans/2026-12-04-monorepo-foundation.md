# Monorepo foundation Implementation Plan

> **For agents:** Execute with `executing-plans`. Load stack skills per task.

**Goal:** Scaffold the full pnpm/Turborepo stack per approved design.

**Architecture:** Four workspace packages; shared Zod; Supabase JWT + dev auth bypass; Prisma User; S3 presign; Docker Compose local infra.

**Tech stack:** React 19/Vite, NestJS, Prisma, PostgreSQL, Tailwind/shadcn, Turborepo

**Spec:** [2026-12-04-monorepo-foundation-design.md](../specs/2026-12-04-monorepo-foundation-design.md)

## Cross-package map

| Layer    | Paths                         | Responsibility                      |
| -------- | ----------------------------- | ----------------------------------- |
| shared   | `packages/shared/src/**`      | Zod, `DEV_AUTH_USER`, API contracts |
| database | `packages/database/prisma/**` | schema, migrations, client export   |
| api      | `apps/api/src/**`             | Nest modules, auth, storage, health |
| web      | `apps/web/src/**`             | SPA, auth UI, dashboard             |

## Global constraints

- `apps/web` never imports `@specagentify/database`.
- No secrets in git; `.env.example` only.
- `DISABLE_AUTH` / `VITE_DISABLE_AUTH` forbidden in production builds/runtime.
- Contract changes require shared + consumer updates in one scope.

## Tasks

### Task 1: Root workspace

**Files:** `package.json`, `pnpm-workspace.yaml`, `turbo.json`, `tsconfig.base.json`, `eslint.config.mjs`, `.prettierrc`, `.dockerignore`, `.gitignore`

**Verification:** `pnpm install` succeeds

### Task 2: Docker Compose + LocalStack init

**Files:** `docker-compose.yml`, `infra/localstack/init-s3.sh`

**Verification:** `docker compose up -d` healthy

### Task 3: packages/shared

**Verification:** `pnpm turbo run test lint typecheck --filter=@specagentify/shared`

### Task 4: packages/database

**Verification:** `pnpm --filter @specagentify/database db:generate` and migrate against local Postgres

### Task 5: apps/api

**Verification:** `pnpm turbo run test lint build --filter=@specagentify/api`

### Task 6: apps/web

**Verification:** `pnpm turbo run test lint build --filter=@specagentify/web`

### Task 7: Dockerfiles + CI

**Verification:** `docker build` both images; CI yaml present

### Task 8: Docs + full gate

**Verification:** `pnpm turbo run typecheck lint test build`
