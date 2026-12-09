# Shared packages (`packages/**`) — setup

## Packages

| Package                     | Role                                      |
| --------------------------- | ----------------------------------------- |
| `@specagentify/shared`      | Zod schemas, types, `DEV_AUTH_USER`       |
| `@specagentify/database`    | Prisma schema, migrations, client export  |
| `@specagentify/tool-engine` | Pure OpenAPI → MCP tool definition engine |

## Tool engine (`packages/tool-engine`)

```bash
pnpm --filter @specagentify/tool-engine test        # vitest + coverage (≥ 90 % lines)
pnpm turbo run typecheck lint test build --filter=@specagentify/tool-engine
```

- **Boundary:** no I/O, no Nest, no Prisma, never imports `apps/*`; consumed by
  `apps/api` only. Web must not import it.
- Input is an already-**dereferenced** OpenAPI 3.x / Swagger 2 object (may
  contain object cycles); never call `JSON.stringify` on raw input.
- Treat every spec string as untrusted: use `sanitizeText` / `clean`, and never
  copy `__proto__` / `constructor` / `prototype` keys.
- Snapshots live next to the tests (`test/__snapshots__`). Update with
  `pnpm --filter @specagentify/tool-engine exec vitest run -u` **and review the
  diff** — a changed `contentHash` means re-imports will show "changed".
- Spec: `docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md`.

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
