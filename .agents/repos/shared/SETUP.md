# Shared packages (`packages/**`) — setup

## Packages

| Package                  | Role                                     |
| ------------------------ | ---------------------------------------- |
| `@specagentify/shared`   | Zod schemas, types, `DEV_AUTH_USER`      |
| `@specagentify/database` | Prisma schema, migrations, client export |

## Database env

Copy `packages/database/env.example` → `packages/database/.env` (Postgres on host port **55432** by default).

```bash
pnpm --filter @specagentify/database db:generate
pnpm --filter @specagentify/database exec prisma migrate deploy
```

## Rules

- Web must **not** import `@specagentify/database`.
- Contract changes require coordinated updates to web and API.

Skills: `typescript-standards`, `prisma-postgres`, `turborepo-monorepo`.
