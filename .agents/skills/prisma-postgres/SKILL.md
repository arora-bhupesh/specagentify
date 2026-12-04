---
name: prisma-postgres
description: >-
  Prisma and PostgreSQL conventions for specagentify: schema location,
  migrations, transactions, N+1. Use when touching the database layer.
---

# Prisma and PostgreSQL

Data layer for the API. Schema and client live in **`packages/database/`**
(`@specagentify/database`).

## When to use

**MUST** apply when editing `schema.prisma`, migrations, Prisma queries, or DB
env configuration.

## Scope

- `packages/database/**` (planned)
- `apps/api/**` Prisma modules and repositories
- `prisma/**` if colocated under API before extraction

## Schema

- Single source of truth: one Prisma schema for the product database.
- Use meaningful model and field names; `@@map` / `@map` only when DB naming
  differs from TypeScript style.
- Indexes for foreign keys and frequent filters; document unusual indexes in
  comments or LESSONS.

## Migrations

- **Development:** `prisma migrate dev` with named migrations—commit migration
  SQL.
- **Production:** `prisma migrate deploy` in release pipeline—never `migrate
  dev` in prod.
- Do not hand-edit applied migration history; add a new migration to fix mistakes.

## Client usage

- Inject Prisma via Nest service (e.g. `PrismaService` extending client) with
  lifecycle hooks for connect/disconnect.
- Do not import Prisma client in `apps/web`.

## Queries

- Prefer `findMany` / `findUnique` with `select` or `include` deliberate—avoid
  over-fetching large graphs.
- Watch N+1: use `include` or batch queries; promote patterns to LESSONS if
  recurring.
- Transactions: `prisma.$transaction` for multi-step invariants.

## Types

- Export types safe for `packages/shared` when the web needs them; do not leak
  raw Prisma models to the SPA unless they are intentionally public DTOs.

## Secrets

- `DATABASE_URL` only in API/runtime env—never in Vite env or git.
- Use connection pooling appropriate to deploy target (document in SETUP when
  known).

## Seeding

- Seed scripts idempotent where possible; dev-only data clearly separated from
  prod paths.

## Learnings

DB gotchas → `repos/api/LESSONS.md` or `repos/shared/LESSONS.md` for schema
shared across packages.