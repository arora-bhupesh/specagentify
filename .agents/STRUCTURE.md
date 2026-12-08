# Product structure — specagentify

**Status:** Monorepo scaffolded (`apps/`, `packages/` on disk).

## Workspace packages

| Directory               | npm name                    | Role                                  |
| ----------------------- | --------------------------- | ------------------------------------- |
| `apps/web/`             | `@specagentify/web`         | React/Vite SPA                        |
| `apps/api/`             | `@specagentify/api`         | NestJS HTTP API                       |
| `packages/shared/`      | `@specagentify/shared`      | Types, Zod, constants                 |
| `packages/database/`    | `@specagentify/database`    | Prisma schema + client                |
| `packages/tool-engine/` | `@specagentify/tool-engine` | OpenAPI → MCP tool definitions (pure) |

## Target tree

```text
specagentify/
├── apps/
│   ├── api/src/          # Nest modules
│   └── web/src/          # React SPA
├── packages/
│   ├── database/prisma/  # schema + migrations
│   ├── shared/src/       # wire contracts
│   └── tool-engine/src/  # OpenAPI → MCP tool definitions (pure)
├── docs/agents/          # specs + plans (workflows)
├── docs/security/        # living security docs (checklist, threat model, secrets)
├── docker-compose.yml    # local Postgres + LocalStack
└── .agents/              # agent skills + LESSONS
```

## Boundaries

- **HTTP only** between `apps/web` and `apps/api`.
- **Web** may depend on `@specagentify/shared` only—not database or Nest code.
- **API** may depend on `@specagentify/shared` and `@specagentify/database`.
- **Contracts** for both clients live in `packages/shared`.
- **`packages/tool-engine` is pure:** no I/O (no fetching, no `$ref`
  resolution, no clock/randomness), no Nest, no Prisma, no `apps/*` imports.
  It takes an already-dereferenced OpenAPI document and returns data.
  Consumers: `apps/api` only (import S05, management S06, execution S09, MCP
  server S11, enrichment S15). Web must not import it.

## Tool engine (S03)

- **Spec:** [`docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md`](../docs/agents/specs/2026-12-08-mcp-tool-definition-v2.md)
  (`TOOL_DEFINITION_SPEC_VERSION = '2.0.0'`).
- **Entry points** (`packages/tool-engine/src/index.ts`): `generateTools`
  (OpenAPI → tools + diagnostics), `buildHttpRequest` (MCP args → HTTP request
  via `argMap`), `resolveEffectiveTool` (generated ⊕ enrichment ⊕ overrides),
  `renderWireTool` / `shapeOutput` / `definitionHash`, `lintTool` /
  `lintProject`, `toWireName`.
- **Invariants:** deterministic output; every MCP argument is in exactly one
  `argMap` binding; imported text is sanitised and untrusted; limits produce
  diagnostics, not crashes. Spec-derived keys `__proto__` / `constructor` /
  `prototype` are never copied.
- **Format:** CommonJS (like `shared`) so the Nest API and Jest can `require` it.

## Tenancy and authorization (S02)

- **Workspace is the tenant.** Every tenant-owned row has `workspaceId`;
  personal workspace provisioned on first sign-in; roles Owner / Admin /
  Editor / Viewer.
- **Matrix:** `packages/shared/src/authz/permissions.ts` (API enforces, web
  disables controls with the same reasons).
- **API:** `apps/api/src/authz/` (decorators, `AuthzGuard`, route inventory),
  `apps/api/src/workspaces/` (session, provisioning, workspace resolution),
  `apps/api/src/prisma/tenant-guard.extension.ts` (unscoped queries throw),
  `apps/api/src/projects/` (`ProjectAccessService` — the entry point for
  project-owned data; environments feed the egress allowlist).
- **Web:** `apps/web/src/features/workspaces/` (`WorkspaceProvider`,
  `usePermission`), `apps/web/src/features/shell/` (app shell, ⌘K),
  `apps/web/src/components/` (design system).

## Cross-package dependencies

| Consumer               | Producer               | Notes                                              |
| ---------------------- | ---------------------- | -------------------------------------------------- |
| `apps/web`             | `packages/shared`      | Shared types and validation                        |
| `apps/web`             | `apps/api`             | HTTP `/api/*` (dev proxy in Vite)                  |
| `apps/api`             | `packages/shared`      | DTOs / version constants                           |
| `apps/api`             | `packages/database`    | Prisma client                                      |
| `apps/api`             | `packages/tool-engine` | Tool generation, request building, lint (from S05) |
| `packages/tool-engine` | —                      | Pure; Node built-ins only (`node:crypto`)          |
| `packages/database`    | —                      | Prisma only                                        |

When a field or route changes on the API, update **shared + api + web** together
or document deferral in [`.agents/repos/shared/LESSONS.md`](repos/shared/LESSONS.md).

## Agent documentation

| Concern               | Doc                                                      |
| --------------------- | -------------------------------------------------------- |
| Skill catalog         | [`.agents/skills/README.md`](skills/README.md)           |
| Task routing          | Root [`AGENTS.md`](../AGENTS.md)                         |
| Root / monorepo setup | [`.agents/repos/root/SETUP.md`](repos/root/SETUP.md)     |
| Web                   | [`.agents/repos/web/SETUP.md`](repos/web/SETUP.md)       |
| API                   | [`.agents/repos/api/SETUP.md`](repos/api/SETUP.md)       |
| Shared                | [`.agents/repos/shared/SETUP.md`](repos/shared/SETUP.md) |
