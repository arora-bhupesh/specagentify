# Root — setup

## Prerequisites

- Node.js 22+
- pnpm 8 (`corepack enable`)
- Docker (Postgres + LocalStack)

## Install

```bash
pnpm install
```

## Environment

Copy examples (gitignored `.env` files):

```bash
cp packages/database/env.example packages/database/.env
cp apps/api/env.example apps/api/.env
cp apps/web/env.development.example apps/web/.env.development
```

Default local auth bypass: `DISABLE_AUTH=true` in `apps/api/.env` and `VITE_DISABLE_AUTH=true` in `apps/web/.env.development` (dev server only). Set Supabase vars when testing real auth.

## Local infrastructure

```bash
pnpm db:up    # docker compose up -d
pnpm db:down  # docker compose down
```

Default host ports (override in `docker-compose.yml` if busy):

| Service       | Host port |
| ------------- | --------- |
| Postgres      | `55432`   |
| LocalStack S3 | `14566`   |

## Database

```bash
pnpm --filter @specagentify/database db:generate
pnpm --filter @specagentify/database exec prisma migrate deploy
```

## Dev

```bash
pnpm dev
```

- Web: http://localhost:5173 (Vite proxies `/api` → API)
- API: http://localhost:3000/api

## Quality

Lint first, then format before you hand off or open a PR:

```bash
pnpm turbo run lint --filter=<package-you-touched>
pnpm format          # or format:check in CI
pnpm turbo run typecheck test build
```

Full monorepo gate (matches CI):

```bash
pnpm format:check
pnpm turbo run typecheck lint test build
```

## Design reference

[`docs/agents/specs/2026-12-04-monorepo-foundation-design.md`](../../../docs/agents/specs/2026-12-04-monorepo-foundation-design.md)
