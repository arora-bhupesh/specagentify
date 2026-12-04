---
name: turborepo-monorepo
description: >-
  Turborepo and pnpm workspace boundaries for specagentify: app vs package
  imports, env placement, shared contracts. Use when changing workspace layout,
  dependencies, or turbo config.
---

# Turborepo monorepo

Planned layout is documented in `.agents/STRUCTURE.md`.

## When to use

**MUST** apply when adding packages, changing `pnpm-workspace.yaml`, `turbo.json`,
root `package.json` scripts, or **cross-app** dependencies.

## Scope

- Repository root config
- `apps/**`
- `packages/**`

## Package roles

| Package             | May import                                        | Must not                                |
| ------------------- | ------------------------------------------------- | --------------------------------------- |
| `apps/web`          | `packages/shared`, npm deps for browser           | `apps/api`, Nest modules, Prisma server |
| `apps/api`          | `packages/shared`, `packages/database`, Nest deps | `apps/web`                              |
| `packages/shared`   | Other shared libs only; no app code               | `apps/*`                                |
| `packages/database` | Prisma, shared types                              | Frontend-only APIs                      |

## Dependency direction

```text
apps → packages → (no apps)
```

Circular workspace dependencies are forbidden.

## Environment variables

- **Web:** only `VITE_*` (or equivalent) in `apps/web`; never server secrets in
  the SPA bundle.
- **API:** secrets and DB URLs in `apps/api` env only.
- Document new env vars in `.env.example` for the relevant app when scaffold
  exists.

## Scripts

- Prefer `turbo run <task> --filter=<package>` for targeted builds/tests.
- Root scripts should delegate to turbo, not duplicate per-app logic.

## Shared contracts

- API request/response shapes and shared enums live in `packages/shared`.
- Web and API both import the same Zod schemas or types where validation must
  align.

## New package checklist

1. Add to `pnpm-workspace.yaml`.
2. Set `name` in `package.json` (`@specagentify/...`).
3. Wire `turbo.json` pipeline inputs/outputs when tasks exist.
4. Update `.agents/STRUCTURE.md` if the role is new.

## Breaking changes

If you change a shared export used by multiple apps, update all consumers in
one change or note deferral in `repos/shared/LESSONS.md`.
