# Product structure — specagentify (planned)

**Status:** Target architecture for the product monorepo. The `apps/` and
`packages/` trees are **not scaffolded in this repository yet** unless you see
them on disk. Agent skills and this document describe conventions to follow when
they are added.

## Planned workspace packages

| Directory | npm name (planned) | Role |
|-----------|-------------------|------|
| `apps/web/` | `@specagentify/web` | React/Vite SPA |
| `apps/api/` | `@specagentify/api` | NestJS HTTP API |
| `packages/shared/` | `@specagentify/shared` | Types, Zod, constants |
| `packages/database/` | `@specagentify/database` | Prisma schema + client |

## Target tree

```text
specagentify/
├── apps/
│   ├── api/src/          # Nest modules
│   └── web/src/          # React SPA
├── packages/
│   ├── database/prisma/  # schema + migrations
│   └── shared/src/       # wire contracts
├── docs/agents/          # specs + plans (workflows)
└── .agents/              # agent skills + LESSONS
```

## Boundaries

- **HTTP only** between `apps/web` and `apps/api`.
- **Web** may depend on `@specagentify/shared` only—not database or Nest code.
- **API** may depend on `@specagentify/shared` and `@specagentify/database`.
- **Contracts** for both clients live in `packages/shared`.

## Cross-package dependencies (when built)

| Consumer | Producer | Notes |
|----------|----------|-------|
| `apps/web` | `packages/shared` | Shared types and validation |
| `apps/web` | `apps/api` | HTTP `/api/*` (dev proxy in Vite) |
| `apps/api` | `packages/shared` | DTOs / version constants |
| `apps/api` | `packages/database` | Prisma client |
| `packages/database` | — | Prisma only |

When a field or route changes on the API, update **shared + api + web** together
or document deferral in [`.agents/repos/shared/LESSONS.md`](repos/shared/LESSONS.md).

## Agent documentation

| Concern | Doc |
|---------|-----|
| Skill catalog | [`.agents/skills/README.md`](skills/README.md) |
| Task routing | Root [`AGENTS.md`](../AGENTS.md) |
| Root / monorepo setup (when exists) | [`.agents/repos/root/SETUP.md`](repos/root/SETUP.md) |
| Web | [`.agents/repos/web/SETUP.md`](repos/web/SETUP.md), skills `react-standards`, `vite-spa` |
| API | [`.agents/repos/api/SETUP.md`](repos/api/SETUP.md), skills `nestjs-standards`, `prisma-postgres` |
| Shared | [`.agents/repos/shared/SETUP.md`](repos/shared/SETUP.md) |