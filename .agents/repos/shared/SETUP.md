# Shared packages (`packages/**`) — setup

**Status:** `packages/` is **not in the repository yet**.

## Planned packages

| Package | Role |
|---------|------|
| `@specagentify/shared` | Types, Zod schemas, constants for web and API |
| `@specagentify/database` | Prisma schema, migrations, client re-export |

## When the directory exists

- Web must **not** import `@specagentify/database`.
- API may import both shared and database packages.
- Contract changes require coordinated updates to web and API (see
  [`.agents/repos/shared/LESSONS.md`](./LESSONS.md)).

See skills: `typescript-standards`, `prisma-postgres`, `turborepo-monorepo`.